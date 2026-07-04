import os
import json
import csv
import io
import requests

# Safe imports for external libraries
try:
    import pypdf
except ImportError:
    pypdf = None

try:
    import docx
except ImportError:
    docx = None

try:
    import pptx
except ImportError:
    pptx = None

try:
    import openpyxl
except ImportError:
    openpyxl = None


def extract_text_from_pdf(file_path):
    if not pypdf:
        return "[Error: pypdf library is not installed on the server]"
    try:
        reader = pypdf.PdfReader(file_path)
        text_parts = []
        for i, page in enumerate(reader.pages):
            page_text = page.extract_text()
            if page_text:
                text_parts.append(f"--- Page {i+1} ---\n{page_text}")
        return "\n\n".join(text_parts) if text_parts else "[Empty PDF]"
    except Exception as e:
        return f"[Error parsing PDF: {str(e)}]"


def extract_text_from_docx(file_path):
    if not docx:
        return "[Error: python-docx library is not installed on the server]"
    try:
        doc = docx.Document(file_path)
        text_parts = []
        for para in doc.paragraphs:
            if para.text.strip():
                text_parts.append(para.text)
        
        # Also extract text from tables
        for table in doc.tables:
            for row in table.rows:
                row_text = [cell.text.strip() for cell in row.cells]
                if any(row_text):
                    text_parts.append(" | ".join(row_text))
                    
        return "\n".join(text_parts) if text_parts else "[Empty Document]"
    except Exception as e:
        return f"[Error parsing DOCX: {str(e)}]"


def extract_text_from_pptx(file_path):
    if not pptx:
        return "[Error: python-pptx library is not installed on the server]"
    try:
        prs = pptx.Presentation(file_path)
        text_parts = []
        for i, slide in enumerate(prs.slides):
            slide_text = []
            for shape in slide.shapes:
                if hasattr(shape, "text") and shape.text.strip():
                    slide_text.append(shape.text.strip())
            if slide_text:
                text_parts.append(f"--- Slide {i+1} ---\n" + "\n".join(slide_text))
        return "\n\n".join(text_parts) if text_parts else "[Empty Presentation]"
    except Exception as e:
        return f"[Error parsing PPTX: {str(e)}]"


def extract_text_from_xlsx(file_path):
    if not openpyxl:
        return "[Error: openpyxl library is not installed on the server]"
    try:
        wb = openpyxl.load_workbook(file_path, data_only=True, read_only=True)
        text_parts = []
        for sheet_name in wb.sheetnames:
            sheet = wb[sheet_name]
            sheet_rows = []
            
            # Read rows safely
            for row in sheet.iter_rows(values_only=True):
                # Filter out None values and convert everything to string
                row_vals = [str(val).strip() if val is not None else "" for val in row]
                if any(row_vals):  # only keep non-empty rows
                    sheet_rows.append(" | ".join(row_vals))
            
            if sheet_rows:
                text_parts.append(f"--- Sheet: {sheet_name} ---\n" + "\n".join(sheet_rows))
        return "\n\n".join(text_parts) if text_parts else "[Empty Excel Sheet]"
    except Exception as e:
        return f"[Error parsing Excel: {str(e)}]"


def extract_text(file_path, hf_token=None):
    """
    Extracts text from the given file path based on its extension.
    Falls back gracefully if the file is binary or can't be decoded.
    """
    if not os.path.exists(file_path):
        return f"[Error: File not found at {file_path}]"
    
    _, ext = os.path.splitext(file_path.lower())
    
    # 1. Handle specialized document formats
    if ext == '.pdf':
        return extract_text_from_pdf(file_path)
    elif ext == '.docx':
        return extract_text_from_docx(file_path)
    elif ext in ('.pptx', '.ppt'):
        return extract_text_from_pptx(file_path)
    elif ext in ('.xlsx', '.xls'):
        return extract_text_from_xlsx(file_path)
    
    # 2. Handle known media files
    if ext in ('.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp'):
        size_kb = os.path.getsize(file_path) / 1024.0
        return f"[Image File: {os.path.basename(file_path)} | Size: {size_kb:.2f} KB | (Visual content attached and processed by Vision LLM)]"
    elif ext in ('.mp3', '.wav', '.ogg', '.m4a'):
        size_mb = os.path.getsize(file_path) / (1024.0 * 1024.0)
        transcript = transcribe_audio(file_path, hf_token=hf_token)
        return f"[Audio File: {os.path.basename(file_path)} | Size: {size_mb:.2f} MB]\n\n--- Transcript ---\n{transcript}"
    elif ext in ('.mp4', '.avi', '.mkv', '.mov', '.webm'):
        size_mb = os.path.getsize(file_path) / (1024.0 * 1024.0)
        return f"[Video File: {os.path.basename(file_path)} | Size: {size_mb:.2f} MB | (Video frame sequence attached and processed by Vision LLM)]"
        
    # 3. Handle text-based/code files natively
    try:
        # Try UTF-8 first
        with open(file_path, 'r', encoding='utf-8', errors='replace') as f:
            return f.read()
    except UnicodeDecodeError:
        try:
            # Fall back to Latin-1
            with open(file_path, 'r', encoding='latin-1') as f:
                return f.read()
        except Exception as e:
            return f"[Error reading file as text: {str(e)}]"
    except Exception as e:
        return f"[Error: {str(e)}]"


def transcribe_audio(file_path, hf_token=None):
    """Transcribes audio file using Hugging Face Serverless Inference API."""
    token = hf_token or os.getenv("HF_TOKEN")
    if not token:
        return "[Audio Transcript: (HF_TOKEN not set on server, transcription skipped)]"
        
    api_url = "https://api-inference.huggingface.co/models/openai/whisper-large-v3"
    headers = {"Authorization": f"Bearer {token}"}
    
    try:
        with open(file_path, "rb") as f:
            data = f.read()
        res = requests.post(api_url, headers=headers, data=data, timeout=45)
        if res.status_code == 200:
            result = res.json()
            text = result.get("text", "").strip()
            return text if text else "[Empty Transcript]"
        else:
            return f"[Audio Transcript Error (API Status {res.status_code}): {res.text}]"
    except Exception as e:
        return f"[Audio Transcript Error: {str(e)}]"


def extract_video_frames(file_path, max_frames=5):
    """
    Extracts up to max_frames from the video, resizes them,
    and returns them as a list of base64 strings.
    """
    try:
        import cv2
        import base64
    except ImportError:
        print("OpenCV not installed, cannot extract video frames.")
        return []
        
    try:
        cap = cv2.VideoCapture(file_path)
        if not cap.isOpened():
            return []
            
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        if total_frames <= 0:
            return []
            
        if total_frames <= max_frames:
            indices = list(range(total_frames))
        else:
            indices = [int(i * (total_frames - 1) / (max_frames - 1)) for i in range(max_frames)]
            
        frames_b64 = []
        for idx in indices:
            cap.set(cv2.CAP_PROP_POS_FRAMES, idx)
            ret, frame = cap.read()
            if not ret:
                continue
            # Resize frame to max width/height of 640px to reduce payload size
            h, w = frame.shape[:2]
            max_size = 640
            if w > max_size or h > max_size:
                if w > h:
                    new_w = max_size
                    new_h = int(h * (max_size / w))
                else:
                    new_h = max_size
                    new_w = int(w * (max_size / h))
                frame = cv2.resize(frame, (new_w, new_h))
                
            ret, buffer = cv2.imencode('.jpg', frame)
            if ret:
                b64_str = base64.b64encode(buffer).decode('utf-8')
                frames_b64.append(b64_str)
                
        cap.release()
        return frames_b64
    except Exception as e:
        print(f"Error extracting video frames: {e}")
        return []
