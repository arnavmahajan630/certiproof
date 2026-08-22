"""Teacher-uploaded answer-sheet transcription via the Gemini API (free tier).

Explicitly out of scope, by design (see plan/hi-fancy-rain.md Part C): no
verification that this transcription came from the claimed model, or that it's
accurate. The answer text is trusted the same way a human-typed answer already
is — the ZK/witness_hash machinery begins after the text exists, regardless of
its origin. This is a disclosed demo mechanism, not a gap discovered later.
"""
import hashlib
import os

from google import genai
from google.genai import types

DEFAULT_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.0-flash")

TRANSCRIBE_PROMPT = (
    "You are transcribing a photographed or scanned handwritten exam answer sheet. "
    "Transcribe the student's written answer text exactly as written, correcting only "
    "obvious OCR artifacts (not spelling/grammar). Output only the transcribed answer "
    "text, no commentary, no markdown formatting."
)

class GeminiNotConfigured(Exception):
    """Raised when GEMINI_API_KEY is missing or blank — distinct from a live API
    failure (bad key, quota, network) so callers can tell "not set up" apart from
    "configured but broken" and respond to each appropriately."""


class GeminiRequestFailed(Exception):
    """The API key is present but the live call itself failed (bad key, quota,
    network, model unavailable, etc). Wraps the SDK's raw error with a short,
    stable message instead of leaking its full exception text to callers."""


_client: "genai.Client | None" = None


def _get_client() -> "genai.Client":
    global _client
    if _client is None:
        api_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if not api_key:
            raise GeminiNotConfigured("GEMINI_API_KEY is not set (or is blank) in ml-worker/.env")
        _client = genai.Client(api_key=api_key)
    return _client


def transcribe(image_bytes: bytes, mime_type: str = "image/jpeg") -> dict:
    client = _get_client()
    try:
        response = client.models.generate_content(
            model=DEFAULT_MODEL,
            contents=[
                types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
                TRANSCRIBE_PROMPT,
            ],
        )
    except GeminiNotConfigured:
        raise
    except Exception as e:
        raise GeminiRequestFailed(f"Gemini API call failed ({type(e).__name__}): {e}") from e

    answer_text = (response.text or "").strip()
    if not answer_text:
        raise GeminiRequestFailed(
            "Gemini returned an empty transcription — the image may be unreadable, "
            "blocked by a safety filter, or the response was truncated"
        )
    raw_response_hash = hashlib.sha256(str(response).encode("utf-8", errors="ignore")).hexdigest()
    return {"answer_text": answer_text, "ocr_raw_response_hash": raw_response_hash}
