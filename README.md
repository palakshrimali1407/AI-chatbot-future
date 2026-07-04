# Multimodal AI Chat Assistant & Document Q&A Platform

A modern, full-stack web application designed for interactive Chat, Document Q&A, and Multimodal Media processing. Built using a lightweight **Flask backend** and a premium, responsive **HTML5/CSS3/JS frontend**, this platform allows users to ask questions about text documents, source code, spreadsheets, images, videos, and audios.

---

## 🌟 Key Features

### 1. Document & Code Q&A
- Recursively parses and extracts content from workspace files.
- Supported text formats: **PDF (`.pdf`), Word (`.docx`), PowerPoint (`.pptx`), Excel (`.xlsx`, `.xls`), JSON, CSV, and Plain Text/Code files**.
- Automatically injects file contents as system context into LLM prompts.

### 2. Multimodal Media Processing
- **Image Analysis**: Processes images (`.jpg`, `.jpeg`, `.png`, `.webp`) using a Vision Language Model.
- **Video Processing**: Automatically extracts frame sequences from videos (`.mp4`, `.avi`, etc.) using **OpenCV**, rendering them as visual inputs for the model.
- **Speech-to-Text (ASR)**: Transcribes audio files (`.mp3`, `.wav`, `.m4a`) on the fly using **Whisper-large-v3** and appends the transcript text to the chat.
- **Dynamic Routing**: Automatically detects visual attachments and routes requests to the **`Qwen/Qwen2.5-VL-72B-Instruct`** model.

### 3. Tactile & Immersive UI/UX
- **Design Aesthetic**: Premium slate gray dark mode (`#121118`) with glassmorphism overlays and high-contrast glowing border feedback.
- **Audio Feedback**: Custom synthesizers built using the **Web Audio API** to generate tactile sounds for button clicks (triangle wave click), file uploads (arpeggio sequence), and completions (double chime).
- **Interactive Background**: Floating canvas particle field background that dynamically resizes and floats.
- **Auto-expanding Inputs**: Message input box automatically resizes based on typed content.

### 4. Security & Offline Storage
- **Browser-Stored API Key**: Hugging Face Access Token is stored securely in the browser's `localStorage` (never hardcoded or saved on the server).
- **Local Chat History**: Persistent chat sessions stored offline using a **SQLite database** (`chat_history.db`).

---

## 🛠️ Technology Stack

- **Backend**: Python 3.12, Flask, SQLite3, OpenAI Python SDK, requests, python-dotenv
- **Media Processing**: OpenCV-headless (video frame extraction), PyPDF (PDF text), python-docx (Word documents), python-pptx (PowerPoint slides), openpyxl (Excel spreadsheets)
- **Frontend**: HTML5, Vanilla CSS3, JavaScript (ES6+), Web Audio API, Canvas API
- **AI Models**: Hugging Face Inference API / Router (`Qwen/Qwen3-8B`, `Qwen/Qwen2.5-VL-72B-Instruct`, `openai/whisper-large-v3`)

---

## 🚀 Installation & Setup

### Prerequisites
Make sure you have **Python 3.12+** installed on your system.

### 1. Clone the repository and navigate to the project directory:
```bash
cd C:\Users\rkheu\Downloads\piyu\piyu
```

### 2. Create and activate a Virtual Environment:
```powershell
# Create environment
python -m venv .venv

# Activate environment (PowerShell)
.\.venv\Scripts\Activate.ps1
```

### 3. Install Dependencies:
```powershell
pip install -r requirements.txt
```

### 4. Run the Application:
```powershell
.\.venv\Scripts\python app.py
```

Open your browser and navigate to **`http://127.0.0.1:5000`**.

---

## 🔑 Configuration & Usage

1. **Entering your API Token**:
   - On the first load, the app will show an overlay modal requesting your **Hugging Face User Access Token**.
   - Input your token (starts with `hf_...`) and click **Save**. You can obtain a token from [Hugging Face Token Settings](https://huggingface.co/settings/tokens).
   - If you need to change your token later, click the key icon (`🔑`) in the header next to the theme toggle.
2. **Uploading Attachments**:
   - Click the paperclip icon (`📎`) inside the text entry bar to stage documents, code, images, video, or audio files.
   - Uploaded attachments will show as card badges above the text input. Click `✕` on any card to remove it.
3. **Chatting**:
   - Type your question in the text area and press **Enter** (or click the Send button).
   - The application will automatically send the text prompt and the context of the files/multimodal media to the AI model.
