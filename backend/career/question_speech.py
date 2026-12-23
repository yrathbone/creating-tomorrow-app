"""Optional spoken interview questions for the résumé interview (#506), corrected under #511.

Off by default. CT_INTERVIEW_SPEECH_ENABLED switches it on. While it is off, the speech POST route answers 404, the status
route answers enabled: false, and the page shows no listen controls.

What may leave the server: the approved text of ONE generic prompt, and only when the member's saved question has the same
approved ID and exactly the same text (whitespace aside). The spoken text always comes from APPROVED_PROMPTS in this file.
It never comes from the browser, from the member's record or from the AI-generated question text. A personalized question
is never spoken; it stays on the page as readable text, and the page shows no listen control for it.

APPROVED_PROMPTS is empty until the founder approves the wording of the first generic prompts. While it is empty, the feature
speaks nothing and the status route reports enabled: false.

Configuration is read from the server environment only. Values are never printed, never returned to the browser and never
written to logs:
  CT_INTERVIEW_SPEECH_ENABLED           on or off (default off)
  ELEVENLABS_API_KEY                    the provider key
  ELEVENLABS_VOICE_ID                   the approved voice identifier
  ELEVENLABS_MODEL_ID                   optional model identifier; left out of the request when unset
  CT_INTERVIEW_SPEECH_MAX_CHARS         longest prompt that may be spoken (default 400)
  CT_INTERVIEW_SPEECH_TIMEOUT_SECONDS   provider timeout (default 10)
  RATE_LIMIT_SPEECH_GLOBAL              all members together, per hour and per day (see abuse_guard.DEFAULTS)
Per-account limits reuse RATE_LIMIT_USER through abuse_guard.user_ai_guard, the same limiter the AI routes use.

The provider is reached only at the fixed HTTPS address PROVIDER_URL. Redirects are never followed: a redirect counts as a
provider failure, so the API key is never sent to any other address.

No request or response is logged. Tests use a mock provider or a loopback test server; no test calls the provider.
"""
import json
import os
import socket
import urllib.error
import urllib.parse
import urllib.request

PROVIDER_URL = "https://api.elevenlabs.io/v1/text-to-speech/"
MAX_AUDIO_BYTES = 2 * 1024 * 1024
DEFAULT_MAX_CHARS = 400
DEFAULT_TIMEOUT_SECONDS = 10.0
ENABLED_VALUES = ("1", "true", "yes", "on")

# The only prompts that may ever be spoken: (question ID, exact approved text). Server-owned and reviewed by the founder.
# Empty until the founder approves the wording; see docs/INTERVIEW_SPEECH.md. Tests replace this tuple; no code edits it.
APPROVED_PROMPTS: tuple[tuple[str, str], ...] = ()

# Member-facing messages. Each says what happened and what to do next. None names a setting, a provider or an error type.
NOT_SPEAKABLE_MESSAGE = "This question isn’t read aloud. Read it on the screen and type or speak your answer."
SPEECH_UNAVAILABLE_MESSAGE = "Reading this question aloud is not available right now. Read it on the screen instead."
SPEECH_TIMEOUT_MESSAGE = "Reading this question aloud took too long. Read it on the screen instead."
QUESTION_GONE_MESSAGE = "That question is no longer in your interview. Check for the latest interview and try again."
SPEECH_MESSAGES = {
    "timeout": SPEECH_TIMEOUT_MESSAGE,
    "provider": SPEECH_UNAVAILABLE_MESSAGE,
    "too_large": SPEECH_UNAVAILABLE_MESSAGE,
    "not_configured": SPEECH_UNAVAILABLE_MESSAGE,
    "not_approved": SPEECH_UNAVAILABLE_MESSAGE,
}


class SpeechError(Exception):
    """A provider or configuration problem, named by kind only. The message never carries the question text, the key,
    the voice identifier or any part of the provider's reply, so an error cannot leak them to a log or a response."""

    def __init__(self, kind: str):
        super().__init__(kind)
        self.kind = kind


def _env_text(name: str) -> str:
    return os.environ.get(name, "").strip()


def speech_enabled() -> bool:
    return _env_text("CT_INTERVIEW_SPEECH_ENABLED").lower() in ENABLED_VALUES


def speech_ready() -> bool:
    """True only when the flag is on AND at least one approved prompt exists. Otherwise the page shows no listen controls."""
    return speech_enabled() and bool(APPROVED_PROMPTS)


def max_chars() -> int:
    try:
        value = int(_env_text("CT_INTERVIEW_SPEECH_MAX_CHARS") or DEFAULT_MAX_CHARS)
        return value if value > 0 else DEFAULT_MAX_CHARS
    except ValueError:
        return DEFAULT_MAX_CHARS


def _timeout_seconds() -> float:
    try:
        value = float(_env_text("CT_INTERVIEW_SPEECH_TIMEOUT_SECONDS") or DEFAULT_TIMEOUT_SECONDS)
        return value if 0 < value <= 60 else DEFAULT_TIMEOUT_SECONDS
    except ValueError:
        return DEFAULT_TIMEOUT_SECONDS


def _normalize(text: str) -> str:
    return " ".join(text.split())


def approved_text_for(question, prompts=None) -> str | None:
    """The approved text to speak for this saved question, or None.

    Speaks only when the saved question's ID AND its text both match an approved entry. The match is exact apart from
    whitespace, so the audio always says what is on the screen. A member's own wording, a changed word, an added name or
    the right text under another ID is refused.
    """
    bank = APPROVED_PROMPTS if prompts is None else prompts
    if not isinstance(question, dict):
        return None
    text = question.get("question")
    if not isinstance(text, str):
        return None
    question_id = str(question.get("id", ""))
    for approved_id, approved_text in bank:
        if question_id == approved_id and _normalize(text) == _normalize(approved_text):
            return approved_text
    return None


def find_question(pending_questions, question_id: str):
    """The saved question with this ID, or None. Only the saved interview is searched, never anything the browser sends."""
    for question in pending_questions or []:
        if isinstance(question, dict) and str(question.get("id", "")) == question_id:
            return question
    return None


def mark_speakable(questions):
    """Each saved question with "speakable": true or false, for the page. The page shows a listen control only for true."""
    if not isinstance(questions, list):
        return questions
    return [
        {**question, "speakable": approved_text_for(question) is not None} if isinstance(question, dict) else question
        for question in questions
    ]


def with_speakable(result):
    """A copy of an AI result whose questions carry the speakable flag. Every other key is unchanged. The saved list is not
    changed, so the interview state token does not change."""
    if not isinstance(result, dict) or "questions" not in result:
        return result
    return {**result, "questions": mark_speakable(result["questions"])}


def _provider_settings() -> tuple[str, str, str | None]:
    api_key = _env_text("ELEVENLABS_API_KEY")
    voice_id = _env_text("ELEVENLABS_VOICE_ID")
    if not api_key or not voice_id:
        raise SpeechError("not_configured")
    model_id = _env_text("ELEVENLABS_MODEL_ID") or None
    return api_key, voice_id, model_id


class _RefuseRedirects(urllib.request.HTTPRedirectHandler):
    """A provider redirect is never followed. urllib would otherwise copy the request, including the xi-api-key header, to the
    address the redirect names. Returning None here makes urllib raise HTTPError for the 3xx reply, which synthesize_speech
    reports as a provider problem."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_RefuseRedirects)


def synthesize_speech(text: str) -> bytes:
    """One request to the speech provider for one approved prompt. Returns the audio bytes.

    The text must equal an entry in APPROVED_PROMPTS. The route checks this too, but the check is repeated here so no other
    text can reach the provider. The payload is that text, plus the model identifier when one is configured. Nothing else is
    sent: no member identifier, no profile field and no other text. Errors are raised as SpeechError with a kind only. The
    provider's reply is never echoed, and neither the URL (it contains the voice identifier) nor the key is put in an
    exception message.
    """
    if text not in {approved for _, approved in APPROVED_PROMPTS}:
        raise SpeechError("not_approved")
    api_key, voice_id, model_id = _provider_settings()
    payload = {"text": text}
    if model_id:
        payload["model_id"] = model_id
    request = urllib.request.Request(
        PROVIDER_URL + urllib.parse.quote(voice_id, safe=""),
        data=json.dumps(payload).encode("utf-8"),
        method="POST",
        headers={"xi-api-key": api_key, "Content-Type": "application/json", "Accept": "audio/mpeg"},
    )
    try:
        with _OPENER.open(request, timeout=_timeout_seconds()) as reply:
            audio = reply.read(MAX_AUDIO_BYTES + 1)
    except urllib.error.HTTPError:
        # Includes every refused redirect: the 3xx reply is an error here, and it is never followed.
        raise SpeechError("provider") from None
    except urllib.error.URLError as error:
        if isinstance(error.reason, (socket.timeout, TimeoutError)):
            raise SpeechError("timeout") from None
        raise SpeechError("provider") from None
    except (socket.timeout, TimeoutError):
        raise SpeechError("timeout") from None
    except OSError:
        raise SpeechError("provider") from None
    if len(audio) > MAX_AUDIO_BYTES:
        raise SpeechError("too_large")
    if not audio:
        raise SpeechError("provider")
    return audio
