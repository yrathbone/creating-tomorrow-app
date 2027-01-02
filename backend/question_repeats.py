"""Keep a follow-up question from asking again for what the person already answered or already recorded (#736).

The provider is told never to repeat itself, but nothing held it to that: a fresh ID let the same question through. These checks are
deliberately narrow. A question is dropped only when its words say the same thing as one already answered, or name work that is plainly
written in the saved profile. Anything in doubt is asked: a repeat is a nuisance, but a dropped question can hide real experience.
They compare words, so a question put in entirely different words is left to the instructions the provider is given.

A "no" covers only that exact question and a "skip" stays unknown: nothing here infers an answer from either one.
Nothing is stored. The history and the record are the ones already sent with the request.
"""
import re

# Wording that frames a question without changing what is asked.
_FRAMING = tuple(
    (re.compile(pattern), replacement)
    for pattern, replacement in (
        (r"n['’]t\b", " not"),
        (r"['’]s\b", ""),
        (r"\b(team members?|co-?workers?|colleagues?|employees?)\b", "staff"),
        (r"\bnew hires?\b", "new staff"),
        (r"\bmicrosoft (excel|word|powerpoint|outlook|sharepoint|onenote)\b", r"\1"),  # not "teams" or "office"
        (r"\b(deal|deals|dealt|dealing) with\b", "handle"),
        (r"\b(each|every) (day)\b", "daily"),
        (r"\b(each|every) (week)\b", "weekly"),
        (r"\b(each|every) (month)\b", "monthly"),
        (r"\bin (any|one|some) of your (roles|jobs|positions)\b", " "),
        (r"\bin (your|that|this|any) ((current|previous|past) )?(role|job|position|capacity)\b", r" \2 "),  # "previous" stays
        (r"\bas part of (your|any|that|this|the) (role|job|work|position)\b", " "),
        (r"\b(at any point|at some point|at all|at work|on the job|in the past)\b", " "),
        (r"\beven (briefly|once|a little|occasionally)\b", " "),
        (r"\bfor (accuracy|errors|mistakes)\b", " "),
        # "worked on cars" is not "have a car", but "worked on the weekend" only says when.
        (r"\bwork(s|ed|ing)? on\b(?!( the| a)? (weekend|holiday|night|evening|shift|(mon|tues|wednes|thurs|fri|satur|sun)day)s?\b)", "workon"),
        (r"\bbefore\W*$", " "),
        (r"\bwork[- ](order|permit)s?\b", r"work\1"),
        (r"\bon[- ]call\b", "oncall"),
        (r"\b(e|de|re|co|pre|non)-", r"\1"),
    )
)

# Examples offered to jog a memory. They are set aside only when the rest of the question matches one that was asked without them.
_EXAMPLES = re.compile(r"\([^)]*(\be\.g\.|\b(for example|for instance|such as|like)\b)[^)]*\)|[,:?]?\s*(\be\.g\.|\bfor (example|instance)\b).*$")

# "Have you been trained?" is not "Have you trained?". The words below it that name a state, not something received, are left out.
# A line of work often drops the "was": "Trained by a manager", "Trained in food safety", "Excel taught by colleagues".
_TAUGHT = "trained|taught|shown|coached|mentored|instructed|educated|briefed|oriented|onboarded"
_DONE_TO = (
    "supervised|managed|guided|reviewed|evaluated|audited|observed|assessed|interviewed|selected|chosen|promoted|awarded|nominated|"
    "recognized|appointed|hired|invited|asked|assigned|given|sent|told|recommended|approved"
)
_RECEIVED = re.compile(
    r"\b(been|being|was|were|get|got|gotten)\s+(you\s+)?((ever|formally)\s+)?(?!(certified|licensed|experienced|interested|skilled|qualified)\b)"
    r"(\w+ed|taught|shown|given|sent|chosen|told|made)\b"
    rf"|^\W*(\w+ly\s+)?({_TAUGHT})\s+(by|on|in|at|under|as|with)\b"
    r"|^\W*(\w+ly\s+)?((hired|promoted|appointed|selected|chosen|nominated|invited|asked|assigned)\s+(as|to|for)|awarded|named|honou?red)\b"
    rf"|\b({_TAUGHT}|{_DONE_TO})\s+by\b"
)

# A question or one line of work is far shorter than this. Without the bound, and without collapsing long gaps, text from the browser
# could keep the patterns above busy for minutes.
_MOST_COMPARED = 1000

_TOKEN = re.compile(r"\.?[a-z0-9]+[+#]*")  # "c", "c++", "c#" and ".net" stay different words

# Words that carry no part of what is asked. Question words (how, what, which, ...) are kept, so "how did you" is not "did you".
_FILLER = frozenset(
    """a an the of to in on at for with and or as by from about into onto against you your yourself their our its them they we us i me my
    he she it this that these those some any other each is are am was were be been being do does did done doing have has had having can
    could will would shall should may might must ever also please previously there here then than so if while experience experienced
    use used using uses perform performed performing performs work worked working works""".split()
)
# Capitals that are a different word from the filler they look like once lowercased.
_ACRONYMS = ((re.compile(r"\bIT\b"), "infotech"), (re.compile(r"\bOR\b"), "operatingroom"))

# Different words for the same thing. The first word of each line stands for the rest.
_SAME = {
    word: line.split()[0]
    for line in (
        "check checks checked checking verify verifies verified verifying verification validate validates validated validating "
        "inspect inspects inspected inspecting inspection confirm confirms confirmed confirming",
        "record records file files document documents documentation",
        "train trains trained training teach teaches taught teaching onboard onboards onboarded onboarding",
        "create creates created creating creation prepare prepares prepared preparing preparation produce produces produced producing "
        "make makes made making write writes wrote written writing",
        "manage manages managed managing management supervise supervises supervised supervising supervision oversee oversees oversaw "
        "overseen overseeing",
        "lead leads led leading leadership",
        "schedule schedules scheduled scheduling book books booked booking",
        "customer customers client clients patron patrons guest guests",
        "cash money",
        "help helps helped helping assist assists assisted assisting",
        "phone phones telephone telephones",
        "certif certify certifies certified certifying certification certifications certificate certificates",
        "license licenses licensed licensing licence licences",
    )
    for word in line.split()
}
# Past forms the rough stem cannot reach.
_PAST = dict(pair.split(":") for pair in (
    "sold:sell bought:buy built:build kept:keep ran:run drove:drive driven:drive met:meet took:take taken:take gave:give given:give "
    "sent:send found:find brought:bring spent:spend paid:pay grew:grow grown:grow began:begin begun:begin chose:choose chosen:choose"
).split())
_CREDENTIALS = frozenset(("certif", "license"))
_HOLDING = frozenset(("hold", "held", "earn", "obtain", "get", "got", "gotten"))

# The words that turn "did you" into "how much did you": set aside to see what a detail question is about.
_ASKING = frozenset("how what which when where who whom whose why many much often long number roughly tell describe".split())


def _stem(word: str) -> str:
    """A rough stem. It only has to give the two sides of one comparison the same form."""
    if len(word) > 4 and word.endswith("ies"):
        word = word[:-3] + "y"
    elif len(word) > 4 and word.endswith(("sses", "ches", "shes", "xes", "zes")):
        word = word[:-2]
    elif len(word) > 3 and word.endswith("s") and not word.endswith(("ss", "us", "is")):
        word = word[:-1]
    if len(word) > 4 and word.endswith("ied"):
        word = word[:-3] + "y"
    elif len(word) > 4 and word.endswith("ed"):
        word = word[:-2]
    elif len(word) > 5 and word.endswith("ing"):
        word = word[:-3]
    if len(word) > 3 and word[-1] == word[-2] and word[-1] not in "aeiouy":
        word = word[:-1]
    if len(word) > 3 and word.endswith("e"):
        word = word[:-1]
    return word


def _words(text, without_examples: bool = False) -> list:
    """The words that carry the meaning of `text`, in order. Anything that is not text has none."""
    if not isinstance(text, str):
        return []
    text = " ".join(text.split())[:_MOST_COMPARED]
    for pattern, replacement in _ACRONYMS:
        text = pattern.sub(replacement, text)
    text = text.lower()
    if without_examples:
        text = _EXAMPLES.sub(" ", text)
    received = ["~received"] if _RECEIVED.search(text) else []  # no word of the text can be spelled like this
    for pattern, replacement in _FRAMING:
        text = pattern.sub(replacement, text)
    words = [_SAME.get(w) or _stem(_PAST.get(w, w)) for w in _TOKEN.findall(text) if w not in _FILLER]
    if _CREDENTIALS.intersection(words):
        words = [w for w in words if w not in _HOLDING]
    return words + received


def _meaning(text, without_examples: bool = False) -> frozenset:
    return frozenset(_words(text, without_examples))


# --- the saved profile -----------------------------------------------------------------------------------------------------

# A line that says something was not done, is only planned or being learned, or has lapsed is not work on record.
_NOT_ON_RECORD = re.compile(
    r"\b(no|not|never|without|want(s|ed|ing)? to|hop(e|es|ed|ing) to|plan(s|ned|ning)? to|look(s|ed|ing)? (to|for)|interested|seeking|goal|"
    r"learn(s|ed|ing|t)?|study(ing)?|studies|student|trainee|training (to|for)|in progress|pursuing|working toward|pending|expired|lapsed|"
    r"inactive|revoked|suspended)\b|n['’]t\b"
)
_CLAUSES = re.compile(r"[.;]\s+|,?\s+and\s+(?=(?:\w+ed|led|ran|built|made|wrote|kept|sold|taught|drove|met)\b)|,\s+(?=\w+ed\b)")


def _record(on_record: str) -> tuple:
    """(names, statements) from the profile text the AI is given: saved role titles, skills and certifications, and what was done."""
    names, statements, section = [], [], ""
    for line in (on_record or "").split("\n"):
        stripped = line.strip()
        if stripped.endswith(":") and not line.startswith((" ", "-", "*")):
            section = stripped.split(" ", 1)[0].rstrip(":")
        elif stripped.startswith("* Skill: "):
            name, _, said = stripped[len("* Skill: "):].partition(" — ")
            names.append((name, stripped))
            statements.append(said)
        elif stripped.startswith("* "):
            statements.append(stripped[2:])
        elif stripped.startswith("- ") and section == "EXPERIENCE":
            names.append((stripped[2:].split(" at ")[0], stripped))
        elif stripped.startswith("- ") and section in ("SKILLS", "CERTIFICATIONS"):
            name, _, said = stripped[2:].partition(" — ")
            names.append((name.split(" (")[0], stripped))
            if section == "SKILLS":
                statements.append(said)
    return names, [clause for text in statements for clause in _CLAUSES.split(" ".join(text.split())) if clause]


def _on_record(meaning: frozenset, on_record: str) -> bool:
    """True when the profile plainly holds what is asked: a saved title, skill or certificate that names it, or one thing done that
    starts with the same action and covers every word of the question."""
    meaning = meaning - {"know"}  # asking whether they know a thing they saved is still asking about it
    if not meaning:
        return False
    names, statements = _record(on_record)
    for name, line in names:
        named = _words(name)
        # Part of a longer name counts only with its first word: "forklift certification" is on a forklift certificate, "safety" is not.
        covers = meaning == set(named) or (len(meaning) > 1 and meaning <= set(named) and named[0] in meaning)
        if named and covers and not _NOT_ON_RECORD.search(line.lower()):
            return True
    if len(meaning) < 2:
        return False
    for clause in statements:
        words = _words(clause)
        if "~received" in words and "~received" not in meaning:
            continue  # "Was shown the checklist" does not say they showed it to anyone
        action = next((w for w in words if not w.endswith("ly")), None)  # "Successfully trained ..." is still training
        if action in meaning and meaning <= set(words) and not _NOT_ON_RECORD.search(clause.lower()):
            return True
    return False


# --- the questions already answered ----------------------------------------------------------------------------------------

def _declined(entry: dict) -> bool:
    """Answered No or Skip, or a detail box left empty."""
    return str(entry.get("answer") or "").strip().lower() in ("", "no", "skip")


def _chain_start(question_id, answered: dict):
    """The id of the question a run of follow-ups started from. `answered` maps the ids of the history to its entries."""
    seen = set()
    while isinstance(question_id, str) and question_id not in seen:
        seen.add(question_id)
        above = answered.get(question_id, {}).get("follow_up_to")
        if not isinstance(above, str):
            break
        question_id = above
    return question_id


def _already_asked(question: dict, history: list, on_record: str) -> bool:
    text = question.get("question")
    meaning, plain = _meaning(text), _meaning(text, without_examples=True)

    def asks_the_same(entry: dict) -> bool:
        # Examples may be left out of either side. Two different sets of examples are left to stand as two questions.
        earlier = _meaning(entry.get("question"))
        return bool(meaning) and (earlier in (meaning, plain) or _meaning(entry.get("question"), without_examples=True) == meaning)

    target = question.get("follow_up_to")
    parent = next((e for e in history if target is not None and e.get("id") == target), None)
    if parent is not None and _declined(parent):
        return True  # nothing follows a No, a Skip or an empty detail box
    if question.get("type") != "detail":
        return any(asks_the_same(e) for e in history) or _on_record(meaning, on_record)

    # A detail question. The same words may be asked about two unrelated answers, so it is compared within its own follow-up chain.
    answered = {e["id"]: e for e in history if isinstance(e.get("id"), str)}
    start = _chain_start(target, answered)
    for entry in history:
        if target is not None and entry.get("follow_up_to") == target and entry.get("type") == "detail" and _declined(entry):
            return True  # the person passed on the detail already
        if (target is None or _chain_start(entry.get("id"), answered) == start) and asks_the_same(entry):
            return True
    subject = meaning - _ASKING
    return bool(subject) and any(
        e.get("type") != "detail" and _declined(e) and _meaning(e.get("question")) - _ASKING == subject for e in history
    )


def drop_repeats(questions, history=(), on_record: str = "") -> list:
    """The questions that may still be asked, in their own order.

    `history` is the answered questions of this review and `on_record` the saved profile text. Anything that is not a question with
    text is passed through unchanged for the existing checks to judge.
    """
    history = [e for e in history or () if isinstance(e, dict) and isinstance(e.get("question"), str)]
    kept, seen = [], set()
    for question in questions:
        if not isinstance(question, dict) or not isinstance(question.get("question"), str):
            kept.append(question)
            continue
        key = (_meaning(question["question"]), question.get("follow_up_to") if question.get("type") == "detail" else None)
        if (key[0] and key in seen) or _already_asked(question, history, on_record):
            continue
        seen.add(key)
        kept.append(question)
    return kept


def restates_record(text, history, on_record: str) -> bool:
    """True for a "discovered" fact that repeats a line of the saved profile and mostly does not come from what the person affirmed."""
    meaning = _meaning(text)
    names, statements = _record(on_record)
    if not meaning or not any(meaning <= _meaning(line) for line in statements + [name for name, _ in names]):
        return False
    said = set()
    for entry in history or ():
        if isinstance(entry, dict) and not _declined(entry):
            said |= _meaning(entry.get("question"))
            if entry.get("type") == "detail":
                said |= _meaning(entry.get("answer"))
    return len(meaning & said) * 2 < len(meaning)  # half or more affirmed: the person did say it
