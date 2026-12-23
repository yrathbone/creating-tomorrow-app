"""Optional spoken interview questions for the résumé interview (#506, the interview speech pilot).

Off by default. CT_INTERVIEW_SPEECH_ENABLED switches it on. While it is off, both routes answer 404 and the page shows no
listen controls.

What may leave the server: the text of ONE question from the member's own saved interview, and only when that text is
speakable (see refusal_reason). Nothing else is sent: no name, e-mail, résumé or profile text, no answers, no identifiers,
and no audio from the member. The browser names a question ID and sends its state token. The question text is read from the
saved interview on the server, never from the browser, so the route cannot be used as a general speech service.

Configuration is read from the server environment only. Values are never printed, never returned to the browser and never
written to logs:
  CT_INTERVIEW_SPEECH_ENABLED           on or off (default off)
  ELEVENLABS_API_KEY                    the provider key
  ELEVENLABS_VOICE_ID                   the approved voice identifier
  ELEVENLABS_MODEL_ID                   optional model identifier; left out of the request when unset
  CT_INTERVIEW_SPEECH_MAX_CHARS         longest question that may be spoken (default 400)
  CT_INTERVIEW_SPEECH_TIMEOUT_SECONDS   provider timeout (default 10)
  RATE_LIMIT_SPEECH_GLOBAL              all members together, per hour and per day (see abuse_guard.DEFAULTS)
Per-account limits reuse RATE_LIMIT_USER through abuse_guard.user_ai_guard, the same limiter the AI routes use.

No request or response is logged. Tests use a mock provider; no test makes a live provider call.
"""
import json
import os
import re
import socket
import urllib.error
import urllib.parse
import urllib.request

PROVIDER_URL = "https://api.elevenlabs.io/v1/text-to-speech/"
MAX_AUDIO_BYTES = 2 * 1024 * 1024
DEFAULT_MAX_CHARS = 400
DEFAULT_TIMEOUT_SECONDS = 10.0
ENABLED_VALUES = ("1", "true", "yes", "on")

# Member-facing messages. Each says what happened and what to do next. None names a setting, a provider or an error type.
NOT_SPEAKABLE_MESSAGE = (
    "This question mentions details from your own record, so it is not read aloud. "
    "Read it on the screen and type or speak your answer."
)
SPEECH_UNAVAILABLE_MESSAGE = "Reading this question aloud is not available right now. Read it on the screen instead."
SPEECH_TIMEOUT_MESSAGE = "Reading this question aloud took too long. Read it on the screen instead."
QUESTION_GONE_MESSAGE = "That question is no longer in your interview. Check for the latest interview and try again."
SPEECH_MESSAGES = {
    "timeout": SPEECH_TIMEOUT_MESSAGE,
    "provider": SPEECH_UNAVAILABLE_MESSAGE,
    "too_large": SPEECH_UNAVAILABLE_MESSAGE,
    "not_configured": SPEECH_UNAVAILABLE_MESSAGE,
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


# Words that begin a question, so a capital letter there is ordinary and not a name.
_QUESTION_STARTERS = frozenset({
    "what", "how", "why", "when", "where", "who", "which", "tell", "describe", "explain", "walk", "think", "imagine",
    "consider", "give", "share", "did", "do", "does", "have", "has", "can", "could", "would", "will", "is", "are", "was",
    "were", "if", "in", "on", "at", "for", "after", "before", "looking", "suppose", "let", "please", "name", "list",
    "recall", "you", "your", "we", "our", "it", "this", "that", "there", "now", "next", "also", "given", "picture",
    "see", "pick", "choose", "summarize", "briefly", "first", "finally", "the", "a", "an", "to", "of", "with", "from",
    "and", "or", "but", "so", "think", "one", "two", "some", "any", "each", "every", "make", "take", "bring", "outline",
})
# Common words of five or more letters that do not identify a member, so they never count as a match to the record.
_COMMON_WORDS = frozenset({
    "about", "after", "again", "against", "along", "among", "answer", "answers", "around", "because", "before", "being",
    "below", "between", "changed", "change", "challenge", "challenges", "communicate", "communication", "conflict",
    "could", "customer", "customers", "decision", "decisions", "describe", "details", "detail", "different", "difficult",
    "during", "example", "examples", "experience", "experiences", "explain", "feedback", "moment", "mistake", "mistakes",
    "other", "people", "person", "problem", "problems", "process", "processes", "project", "projects", "question",
    "questions", "result", "results", "right", "role", "roles", "service", "should", "situation", "skill", "skills",
    "something", "specific", "specifically", "success", "successful", "tell", "thinking", "through", "times", "together",
    "team", "teams", "their", "there", "these", "those", "think", "through", "under", "until", "using", "which", "while",
    "whose", "within", "without", "would", "working", "worked", "work", "imagine", "happened", "happen", "approach",
    "handled", "handle", "learned", "learn", "improve", "improved", "impact", "goals", "goal", "leading", "leader",
    "leadership", "priority", "priorities", "deadline", "deadlines", "again", "share", "shared", "actually", "always",
    "often", "never", "since", "where", "every", "other", "first", "last", "next", "still", "later", "earlier",
})

_WORD = re.compile(r"[A-Za-z][A-Za-z'’-]*")
_LONG_WORD = re.compile(r"[a-z]{5,}")
_CONTACT_OR_LINK = re.compile(r"@|://|www\.", re.IGNORECASE)


def _strings(value):
    """Every text value inside a nested list or dict, so the whole of the member's record is checked, however it is shaped."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from _strings(item)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from _strings(item)


def member_words(record_parts) -> frozenset:
    """The longer lowercase words from the member's own record: roles, education, certifications, suggested facts and the
    summary. Interview categories are not included, because they are generic labels the page shows anyway."""
    found = set()
    for part in record_parts:
        for text in _strings(part):
            found.update(w for w in _LONG_WORD.findall(text.lower()) if w not in _COMMON_WORDS)
    return frozenset(found)


def refusal_reason(text, record_words, limit: int) -> str | None:
    """None when the question may be spoken. Otherwise a short reason code, for tests and for the decision record.

    The rule is deliberately conservative and fails closed. A question is spoken only when it has no digits, no e-mail
    address or link, no name-like capital word (any capital after the first word, other than a lone I, and a first word
    that is not a common question opener), and no longer word that also appears in the member's own record. A refused
    question stays on the page as text.
    """
    if not isinstance(text, str):
        return "not_text"
    body = text.strip()
    if not body:
        return "empty"
    if len(body) > limit:
        return "too_long"
    if any(ch.isdigit() for ch in body):
        return "has_digits"
    if _CONTACT_OR_LINK.search(body):
        return "has_contact_or_link"
    words = _WORD.findall(body)
    for index, word in enumerate(words):
        if not word[0].isupper() or word == "I" or word.startswith("I'"):
            continue
        if index == 0 and word.lower() in _QUESTION_STARTERS:
            continue
        return "has_name_like_word"
    if {w for w in _LONG_WORD.findall(body.lower())} & record_words:
        return "matches_member_record"
    return None


def find_question(pending_questions, question_id: str):
    """The saved question with this ID, or None. Only the saved interview is searched, never anything the browser sends."""
    for question in pending_questions or []:
        if isinstance(question, dict) and str(question.get("id", "")) == question_id:
            text = question.get("question")
            return text if isinstance(text, str) else None
    return None


def _provider_settings() -> tuple[str, str, str | None]:
    api_key = _env_text("ELEVENLABS_API_KEY")
    voice_id = _env_text("ELEVENLABS_VOICE_ID")
    if not api_key or not voice_id:
        raise SpeechError("not_configured")
    model_id = _env_text("ELEVENLABS_MODEL_ID") or None
    return api_key, voice_id, model_id


def synthesize_speech(text: str) -> bytes:
    """One request to the speech provider for one already-approved question. Returns the audio bytes.

    The payload is the question text, plus the model identifier when one is configured. Nothing else is sent: no member
    identifier, no profile field and no other text. Errors are raised as SpeechError with a kind only. The provider's reply
    is never echoed, and neither the URL (it contains the voice identifier) nor the key is put in an exception message.
    """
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
        with urllib.request.urlopen(request, timeout=_timeout_seconds()) as reply:
            audio = reply.read(MAX_AUDIO_BYTES + 1)
    except urllib.error.HTTPError:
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
