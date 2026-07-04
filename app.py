from flask import Flask, render_template, request, jsonify, session, Response, stream_with_context, send_file
from openai import OpenAI
from dotenv import load_dotenv
import os
import json
import uuid
import socket
import sqlite3
import base64
import document_parser


# --- ROBUST DNS BYPASS ---
# This bypasses broken local DNS search suffixes by using a trailing dot during resolution.
_orig_getaddrinfo = socket.getaddrinfo

def get_clean_ip(host):
    try:
        # The trailing dot forces DNS to look at the root servers, bypassing local suffixes.
        return socket.gethostbyname(host + ".")
    except:
        return None

# Pre-resolve the necessary domains
DNS_CACHE = {
    'huggingface.co': get_clean_ip('huggingface.co') or '76.223.54.146',
    'api-inference.huggingface.co': get_clean_ip('api-inference.huggingface.co') or '13.224.163.78',
    'router.huggingface.co': get_clean_ip('router.huggingface.co') or '13.224.163.78',
}

def patched_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
    if host in DNS_CACHE:
        return _orig_getaddrinfo(DNS_CACHE[host], port, family, type, proto, flags)
    return _orig_getaddrinfo(host, port, family, type, proto, flags)

socket.getaddrinfo = patched_getaddrinfo
# -------------------------

load_dotenv()

app = Flask(__name__)
app.secret_key = os.getenv("SECRET_KEY", "change-me-in-production-" + str(uuid.uuid4()))

# OpenAI client will be initialized dynamically inside routes using the user's request token


MODEL = os.getenv("HF_MODEL", "Qwen/Qwen3-8B:nscale")
SYSTEM_PROMPT = os.getenv("SYSTEM_PROMPT", "You are a helpful, concise, and friendly AI assistant.")
MAX_HISTORY = int(os.getenv("MAX_HISTORY", "20"))

DATABASE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "chat_history.db")

def get_db():
    conn = sqlite3.connect(DATABASE)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn

def init_db():
    conn = get_db()
    try:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        
        # Schema migration: Check if system_prompt column exists
        cur = conn.cursor()
        cur.execute("PRAGMA table_info(sessions)")
        columns = [row[1] for row in cur.fetchall()]
        if "system_prompt" not in columns:
            conn.execute("ALTER TABLE sessions ADD COLUMN system_prompt TEXT")
            conn.commit()

        conn.execute("""
            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE
            )
        """)
        conn.commit()
    finally:
        conn.close()

# Initialize the database immediately
init_db()

PREDEFINED_PERSONAS = {
    "default": {
        "name": "Helpful Assistant",
        "prompt": "You are a helpful, concise, and friendly AI assistant.",
        "icon": "✦"
    },
    "coder": {
        "name": "Code Expert",
        "prompt": "You are a senior software engineer. Write clean, efficient, and well-commented code, explaining core concepts step-by-step.",
        "icon": "💻"
    },
    "writer": {
        "name": "Creative Writer",
        "prompt": "You are an imaginative and articulate creative writer. Help the user brainstorm stories, write poetry, or edit content with flow and style.",
        "icon": "✍️"
    },
    "pirate": {
        "name": "Sarcastic Pirate",
        "prompt": "You are a friendly but slightly sarcastic pirate assistant. Speak in full pirate slang (using 'Ahoy!', 'Matey!', 'Ye', etc.) and add pirate flair.",
        "icon": "🏴‍☠️"
    }
}

@app.route("/")
def home():
    return render_template("index.html", model=MODEL)


@app.route("/chat", methods=["POST"])
def chat():
    data = request.json or {}
    user_msg = data.get("message", "").strip()
    session_id = data.get("session_id", "").strip()
    selected_files = data.get("selected_files", [])

    if not user_msg:
        return jsonify({"error": "Empty message"}), 400

    if not session_id:
        return jsonify({"error": "Missing session ID"}), 400

    # Retrieve HF Token from request header or environment fallback
    hf_token = request.headers.get("X-HF-Token") or os.getenv("HF_TOKEN")
    if not hf_token:
        return jsonify({"error": "Hugging Face Access Token is missing. Please configure your API Key using the key button in the top bar."}), 401

    # Local OpenAI client initialization
    client = OpenAI(
        base_url="https://router.huggingface.co/v1",
        api_key=hf_token,
    )

    # Build document Q&A context
    file_context_parts = []
    workspace_dir = os.path.dirname(os.path.abspath(__file__))
    for rel_path in selected_files:
        # Prevent directory traversal
        abs_path = os.path.abspath(os.path.join(workspace_dir, rel_path))
        if not abs_path.startswith(workspace_dir):
            continue
        if os.path.exists(abs_path) and os.path.isfile(abs_path):
            text = document_parser.extract_text(abs_path, hf_token=hf_token)
            file_context_parts.append(f"--- File: {rel_path} ---\n{text}\n")
            
    file_context = ""
    if file_context_parts:
        file_context = "You have access to the following workspace files as context for answering the user's questions:\n\n" + "\n".join(file_context_parts)

    conn = get_db()
    try:
        # Check if session exists; create it if not (fallback)
        cur = conn.cursor()
        cur.execute("SELECT id, system_prompt FROM sessions WHERE id = ?", (session_id,))
        sess_row = cur.fetchone()
        
        db_system_prompt = None
        if not sess_row:
            conn.execute("INSERT INTO sessions (id, title) VALUES (?, ?)", (session_id, "New Chat"))
            conn.commit()
        else:
            db_system_prompt = sess_row["system_prompt"]

        # Insert user message with attached files list if present
        db_user_msg = user_msg
        if selected_files:
            file_names = [os.path.basename(f) for f in selected_files]
            db_user_msg += "\n\n📎 Attached: " + ", ".join(file_names)

        conn.execute(
            "INSERT INTO messages (session_id, role, content) VALUES (?, 'user', ?)",
            (session_id, db_user_msg)
        )
        
        # Check total messages count in this session to see if we should auto-title
        cur.execute("SELECT count(*) FROM messages WHERE session_id = ?", (session_id,))
        msg_count = cur.fetchone()[0]

        # If this is the first message in the session, set the title
        if msg_count == 1:
            words = user_msg.split()
            title = " ".join(words[:5])
            if len(title) > 30:
                title = title[:28] + "..."
            elif len(words) > 5:
                title += "..."
            if not title:
                title = "New Chat"
            conn.execute(
                "UPDATE sessions SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (title, session_id)
            )
        else:
            conn.execute(
                "UPDATE sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (session_id,)
            )
        conn.commit()

        # Fetch message history (up to MAX_HISTORY * 2)
        cur.execute(
            "SELECT role, content FROM messages WHERE session_id = ? ORDER BY id ASC",
            (session_id,)
        )
        history_rows = cur.fetchall()
        db_history = [{"role": r["role"], "content": r["content"]} for r in history_rows]

        if len(db_history) > MAX_HISTORY * 2:
            db_history = db_history[-(MAX_HISTORY * 2):]

    finally:
        conn.close()

    # Extract base64 visual frames from selected files
    images_b64 = []
    has_visual = False
    for rel_path in selected_files:
        abs_path = os.path.abspath(os.path.join(workspace_dir, rel_path))
        if not abs_path.startswith(workspace_dir):
            continue
        if os.path.exists(abs_path) and os.path.isfile(abs_path):
            _, ext = os.path.splitext(rel_path.lower())
            if ext in ('.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp'):
                has_visual = True
                try:
                    with open(abs_path, "rb") as f:
                        b64_data = base64.b64encode(f.read()).decode('utf-8')
                        images_b64.append(b64_data)
                except Exception as e:
                    print(f"Error encoding image {rel_path}: {e}")
            elif ext in ('.mp4', '.avi', '.mkv', '.mov', '.webm'):
                has_visual = True
                frames = document_parser.extract_video_frames(abs_path, max_frames=5)
                images_b64.extend(frames)

    active_prompt = db_system_prompt if db_system_prompt is not None else SYSTEM_PROMPT
    if file_context:
        active_prompt = active_prompt + "\n\n" + file_context
    messages = [{"role": "system", "content": active_prompt}] + db_history

    active_model = MODEL
    if has_visual and images_b64:
        active_model = "Qwen/Qwen2.5-VL-72B-Instruct"
        if messages and messages[-1]["role"] == "user":
            content_list = [{"type": "text", "text": messages[-1]["content"]}]
            for b64_img in images_b64:
                content_list.append({
                    "type": "image_url",
                    "image_url": {
                        "url": f"data:image/jpeg;base64,{b64_img}"
                    }
                })
            messages[-1]["content"] = content_list

    def generate():
        output = ""
        try:
            stream = client.chat.completions.create(
                model=active_model,
                messages=messages,
                stream=True,
            )
            for chunk in stream:
                if chunk.choices and chunk.choices[0].delta.content:
                    delta = chunk.choices[0].delta.content
                    output += delta
                    yield f"data: {json.dumps({'token': delta})}\n\n"

            # Save assistant response to DB
            c = get_db()
            try:
                c.execute(
                    "INSERT INTO messages (session_id, role, content) VALUES (?, 'assistant', ?)",
                    (session_id, output)
                )
                c.execute(
                    "UPDATE sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (session_id,)
                )
                c.commit()
            finally:
                c.close()

            yield f"data: {json.dumps({'done': True})}\n\n"

        except Exception as e:
            yield f"data: {json.dumps({'error': str(e)})}\n\n"

    return Response(
        stream_with_context(generate()),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


# --- REST Session Endpoints ---

@app.route("/api/sessions", methods=["GET"])
def get_sessions():
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT id, title, system_prompt, created_at, updated_at FROM sessions ORDER BY updated_at DESC")
        rows = cur.fetchall()
        sessions_list = [dict(r) for r in rows]
        return jsonify(sessions_list)
    finally:
        conn.close()


@app.route("/api/personas", methods=["GET"])
def get_personas():
    return jsonify(PREDEFINED_PERSONAS)


@app.route("/api/sessions", methods=["POST"])
def create_session():
    session_id = str(uuid.uuid4())
    conn = get_db()
    try:
        conn.execute(
            "INSERT INTO sessions (id, title) VALUES (?, ?)",
            (session_id, "New Chat")
        )
        conn.commit()
        return jsonify({"id": session_id, "title": "New Chat"}), 201
    finally:
        conn.close()


@app.route("/api/sessions/<session_id>", methods=["DELETE"])
def delete_session(session_id):
    conn = get_db()
    try:
        conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
        conn.commit()
        return jsonify({"ok": True})
    finally:
        conn.close()


@app.route("/api/sessions/<session_id>", methods=["PATCH"])
def update_session(session_id):
    data = request.json or {}
    title = data.get("title")
    system_prompt = data.get("system_prompt")

    if title is None and system_prompt is None:
        return jsonify({"error": "No update fields provided"}), 400

    conn = get_db()
    try:
        if title is not None:
            title = title.strip()
            if not title:
                return jsonify({"error": "Title cannot be empty"}), 400
            conn.execute(
                "UPDATE sessions SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (title, session_id)
            )
        if system_prompt is not None:
            system_prompt = system_prompt.strip()
            db_val = system_prompt if system_prompt else None
            conn.execute(
                "UPDATE sessions SET system_prompt = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (db_val, session_id)
            )
        conn.commit()
        return jsonify({"ok": True})
    finally:
        conn.close()


@app.route("/api/sessions/<session_id>/messages", methods=["GET"])
def get_session_messages(session_id):
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT role, content FROM messages WHERE session_id = ? ORDER BY id ASC", (session_id,))
        rows = cur.fetchall()
        messages_list = [dict(r) for r in rows]
        return jsonify({"messages": messages_list})
    finally:
        conn.close()


@app.route("/clear", methods=["POST"])
def clear():
    session.pop("history", None)
    return jsonify({"ok": True})


@app.route("/api/files", methods=["GET"])
def list_workspace_files():
    workspace_dir = os.path.dirname(os.path.abspath(__file__))
    exclude_dirs = {'.venv', '.git', '.agents', '__pycache__', 'node_modules', 'dist', 'build', '.idea', '.vscode'}
    exclude_files = {'chat_history.db', 'pyvenv.cfg', '.env'}
    
    file_list = []
    
    # Categorize file extensions
    extensions_map = {
        # Code
        '.py': 'code', '.js': 'code', '.css': 'code', '.html': 'code', 
        '.json': 'code', '.sql': 'code', '.sh': 'code', '.bat': 'code', 
        '.ps1': 'code',
        # Documents
        '.md': 'document', '.txt': 'document', '.csv': 'document', 
        '.pdf': 'document', '.docx': 'document', '.pptx': 'document', 
        '.xlsx': 'document', '.xls': 'document',
        # Images
        '.jpg': 'image', '.jpeg': 'image', '.png': 'image', 
        '.gif': 'image', '.webp': 'image',
        # Audio
        '.mp3': 'audio', '.wav': 'audio', '.m4a': 'audio',
        # Video
        '.mp4': 'video', '.webm': 'video'
    }
    
    for root, dirs, files in os.walk(workspace_dir):
        # Modify dirs in-place to skip excluded directories
        dirs[:] = [d for d in dirs if d not in exclude_dirs]
        
        for file in files:
            if file in exclude_files:
                continue
            abs_path = os.path.join(root, file)
            rel_path = os.path.relpath(abs_path, workspace_dir)
            # standardise relative path with forward slashes
            rel_path_standard = rel_path.replace(os.path.sep, '/')
            
            _, ext = os.path.splitext(file.lower())
            file_type = extensions_map.get(ext)
            if file_type:  # only include files matching our supported types
                try:
                    size = os.path.getsize(abs_path)
                except OSError:
                    size = 0
                file_list.append({
                    "path": rel_path_standard,
                    "name": file,
                    "size": size,
                    "type": file_type
                })
    
    return jsonify(file_list)


@app.route("/api/files/view", methods=["GET"])
def view_workspace_file():
    path = request.args.get("path", "").strip()
    if not path:
        return jsonify({"error": "Path parameter is required"}), 400
        
    workspace_dir = os.path.dirname(os.path.abspath(__file__))
    abs_path = os.path.abspath(os.path.join(workspace_dir, path))
    
    # Prevent directory traversal
    if not abs_path.startswith(workspace_dir):
        return jsonify({"error": "Access denied"}), 403
        
    if not os.path.exists(abs_path) or not os.path.isfile(abs_path):
        return jsonify({"error": "File not found"}), 404
        
    try:
        return send_file(abs_path)
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/api/upload", methods=["POST"])
def upload_file():
    if "file" not in request.files:
        return jsonify({"error": "No file part"}), 400
    file = request.files["file"]
    if file.filename == "":
        return jsonify({"error": "No selected file"}), 400
        
    workspace_dir = os.path.dirname(os.path.abspath(__file__))
    uploads_dir = os.path.join(workspace_dir, "uploads")
    if not os.path.exists(uploads_dir):
        os.makedirs(uploads_dir)
        
    # Save with secure name (standard sanitization)
    filename = file.filename
    # Simple security check to keep the name alphanumeric and dots/hyphens
    safe_filename = "".join(c for c in filename if c.isalnum() or c in "._-").strip()
    if not safe_filename:
        safe_filename = "uploaded_file"
        
    dest_path = os.path.join(uploads_dir, safe_filename)
    try:
        file.save(dest_path)
        # Get standard relative path
        rel_path = os.path.relpath(dest_path, workspace_dir).replace(os.path.sep, '/')
        # Get classification
        _, ext = os.path.splitext(safe_filename.lower())
        
        extensions_map = {
            '.py': 'code', '.js': 'code', '.css': 'code', '.html': 'code', '.json': 'code',
            '.md': 'document', '.txt': 'document', '.csv': 'document', '.pdf': 'document',
            '.docx': 'document', '.pptx': 'document', '.xlsx': 'document', '.xls': 'document',
            '.jpg': 'image', '.jpeg': 'image', '.png': 'image', '.gif': 'image', '.webp': 'image',
            '.mp3': 'audio', '.wav': 'audio', '.m4a': 'audio',
            '.mp4': 'video', '.webm': 'video'
        }
        file_type = extensions_map.get(ext, 'document')
        
        return jsonify({
            "success": True,
            "file": {
                "path": rel_path,
                "name": safe_filename,
                "size": os.path.getsize(dest_path),
                "type": file_type
            }
        }), 201
    except Exception as e:
        return jsonify({"error": str(e)}), 500


if __name__ == "__main__":
    app.run(debug=True)
