"""Quality checks on a finished, job-targeted resume: is it TRUE to the candidate's profile, and does it READ like a person wrote it?

The AI writes the resume; these checks do not trust it. They are plain code (no AI), so they are fast, free and testable. Each
problem found is an "issue" that the pipeline hands to one small, targeted edit pass (term_pipeline.improve_readability), which
is accepted only if it removes problems without losing a keyword or adding a fact.

Truth checks (the resume may not introduce what the profile does not contain):
  - a number, amount or percentage in the summary or a bullet that is not in the profile or the confirmed facts
    ("10+ years" is allowed while it does not exceed the span from the earliest year in the profile to today);
  - a capitalised name or acronym mid-sentence (a tool, employer, product) that is in neither the profile nor a posting term the
    candidate's evidence supports.
Readability checks (limits a person can feel when reading):
  - a summary of more than 4 sentences, or a summary sentence over 25 words;
  - a bullet over 30 words;
  - more than 3 posting terms packed into one summary sentence (4 for a bullet), which reads like keyword stuffing;
  - two or more dashes in one sentence (the "- from discovery through implementation -" run-on pattern);
  - the same long word three times in one sentence.
"""
import datetime
import re

MAX_SUMMARY_SENTENCES = 4
MAX_SUMMARY_SENTENCE_WORDS = 25
MAX_BULLET_WORDS = 30
MAX_TERMS_PER_SUMMARY_SENTENCE = 3
MAX_TERMS_PER_BULLET = 4

# (#622) "C++" and "C#" are words of their own, so a headline "C++ Developer" is not supported by a profile that says only "C".
_TOKEN = re.compile(r"[A-Za-z0-9]+(?:\+\+|#)?")
_NUMBER = re.compile(r"(?<![A-Za-z0-9])\$?(\d[\d,]*(?:\.\d+)?)(\+?)(\s*(?:years?|yrs?)\b)?", re.I)
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+(?=[A-Z])")
_YEAR = re.compile(r"\b(19[6-9]\d|20[0-4]\d)\b")
_DASHES = re.compile(r"—|–|(?<=\s)-(?=\s)")
_MONTHS = {"january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"}
# Glue words a Title Case phrase keeps ("Data Review And Customer Service"). They are not names the profile must mention (#621).
_NAME_CONNECTORS = {"and", "or", "of", "the", "a", "an", "for", "with", "in", "on", "at", "to", "by", "from", "as", "into", "via", "per",
                    "vs", "nor", "but"}


def _stem(word: str) -> str:
    word = word.lower()
    if len(word) > 3 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


def _token_set(text: str) -> set[str]:
    return {_stem(w) for w in _TOKEN.findall(text or "")}


def _number_key(raw: str) -> str:
    digits = raw.replace(",", "")
    if "." in digits:
        digits = digits.rstrip("0").rstrip(".")
    return digits


# "K-12" (also "K12", "pre-K-12") names a school range, not a figure. Reading its "12" as a number wrongly flagged, and the strike then
# removed, a true headline phrase and summary sentence in the live Daniel Reyes rerun (2026-11-03).
_SCHOOL_RANGE = re.compile(r"\b(?:pre-?)?K\s*[-–—]?\s*12\b", re.I)


def _numbers(text: str) -> list[tuple[str, bool, bool]]:
    """(normalised number, followed by '+', followed by 'years') for each number in the text (a school range such as K-12 is not a number)."""
    text = _SCHOOL_RANGE.sub(" ", text or "")
    return [(_number_key(m.group(1)), bool(m.group(2)), bool(m.group(3))) for m in _NUMBER.finditer(text)]


def _words(text: str) -> int:
    return len(re.findall(r"\S+", text or ""))


def prose_units(resume: dict) -> list[dict]:
    """Every piece of resume prose with a stable address the edit pass can be pointed at: summary sentences and experience bullets."""
    units = []
    summary = (resume.get("summary") or "").strip()
    sentences = [s for s in _SENTENCE_SPLIT.split(summary) if s.strip()]
    for i, sentence in enumerate(sentences):
        units.append({"where": "summary", "kind": "summary", "text": sentence.strip(), "index": i, "count": len(sentences)})
    for job in resume.get("experience") or []:
        for bullet in job.get("bullets") or []:
            units.append({"where": f"bullet under \"{job.get('title', '')}\"", "kind": "bullet", "text": str(bullet), "index": 0, "count": 1})
    return units


# A tenure figure ("10+ years of software engineering") is checked against the dates of the activity its words name, when the profile
# mentions that activity (#620). The words stop at the first clause boundary: a focus clause after a comma is not the subject of the
# figure, so "16 years of experience, with a focus on data review" is a general career claim (#621).
_TENURE_PHRASE = re.compile(r"(?<![A-Za-z0-9])(\d[\d,]*(?:\.\d+)?)\+?\s*(?:years?|yrs?)\b\s*(?:(?:of|in|with|as)\s+(?:an?\s+)?)?((?:(?!\d[\d,]*(?:\.\d+)?\+?\s*(?:years?|yrs?)\b)[^.;:!?])*)", re.I)  # (#623) stops before the next figure, so it is matched too
# (#622) A figure's words also stop where the next figure starts: "16 years of customer service and 1 year of data review" is two claims.
_CLAUSE_END = re.compile(r"[,;:()—–]|\s-\s|\bwith\s+(?:an?\s+|the\s+)?(?:focus|emphasis)\b|\bfocus(?:ed|ing)?\s+on\b|\bemphasi[sz](?:e|es|ed|ing)\b"
                         r"|(?<![A-Za-z0-9])\d[\d,]*(?:\.\d+)?\+?\s*(?:years?|yrs?)\b", re.I)
# Words that name a whole career rather than an activity: "16 years of experience" is the general career.
_GENERAL_WORDS = {"career", "careers", "professional", "industry", "field", "background", "history", "overall", "total", "combined",
                  "employment", "tenure", "practice"}


def _clause_object(words: str) -> str:
    """The words a figure is about, up to the first clause boundary."""
    found = _CLAUSE_END.search(words or "")
    return (words or "")[: found.start()] if found else (words or "")


def _tenure_phrases(text: str) -> list[tuple[str, str]]:
    """(normalised number, the words the figure is about) for each 'N years' phrase in the text."""
    return [(_number_key(m.group(1)), _clause_object(m.group(2))) for m in _TENURE_PHRASE.finditer(text or "")]


def _role_blocks(evidence_text: str, year: int) -> list[tuple[int | None, set[str]]]:
    """Each top-level profile entry, a role header such as "- Role at Company (2021 - 2025)" or a skills line, with the earliest year in
    its header (None when undated) and the roots of the header and the indented bullets under it. Any other line ends the entry."""
    entries: list[list[str]] = []
    current: list[str] | None = None
    for line in (evidence_text or "").splitlines():
        if not line.strip():
            continue
        if line.startswith("-"):
            current = [line]
            entries.append(current)
        elif line[:1].isspace() and current is not None and line.lstrip().startswith(("-", "*")):
            current.append(line)
        else:
            current = None
    blocks = []
    for lines in entries:
        years = [int(y) for y in _YEAR.findall(lines[0])]
        blocks.append((min(years) if years else None, distinct_roots(" ".join(lines))))
    return blocks


def _activity_roots(words: str) -> set[str]:
    """The roots of the activity a figure is about: its content words, without the words that name a whole career."""
    return {r for r in distinct_roots(words) if r not in _GENERAL_ROOTS}


# Nouns that end in "-er" but are not a verb plus "-er" ("customer" is not "custom"), so they are not merged with a verb's root.
_ER_NOT_AGENT = {"customer", "computer", "member", "answer", "paper", "number", "order", "server", "printer", "letter", "offer", "other",
                 "partner", "register", "layer", "water", "power", "tower", "lower", "cover", "driver", "river", "silver", "banner", "poster"}


def _identity(root: str) -> str:
    """(#622) The identity of a content root, for the headline, skill and tenure checks: an agent noun shares its verb's root, so
    "teacher" and "teaching" meet at "teach", and "reviewer" and "review" at "review". Nothing else is merged."""
    if root.endswith("er") and root not in _ER_NOT_AGENT and len(root) - 2 >= 4:
        return root[:-2]
    return root


def _identities(words) -> set[str]:
    """(#622) Words compared by identity: the same word, or the same word with a justified inflection ("reviewed", "reviewer" and
    "review"). A shared prefix is not identity: "PostGIS" and "PostgreSQL" share five letters and are different tools."""
    return {_identity(_root(w)) for w in words}


_ACTIVITY_JOIN = re.compile(r"\s*(?:&|/|\band\b|\bor\b)\s*", re.I)


def _activity_parts(words: str) -> list[set[str]]:
    """(#622) The activities a figure is about, one per named activity: "customer service and data review" names two. Each must be
    verified on its own dates, so one recent activity cannot borrow the earliest date of another."""
    return [roots for roots in (_activity_roots(piece) for piece in _ACTIVITY_JOIN.split(words or "")) if roots]


def _tenure_limit(number: str, phrases: list[tuple[str, str]], blocks, evidence_roots: set[str], year: int, global_max: int | None) -> int | None:
    """The most years a figure may claim: the smallest limit over every phrase with that figure, and over every activity a phrase names.
    A general career figure may use the profile-wide span. A figure about an activity is counted from the earliest dated entry that
    mentions that activity (0 when no dated entry does), and is 0 when the profile never mentions it (#620, #621). Activities are
    compared by their words, not by a shared prefix (#622). None means it cannot be verified."""
    limits: list[int | None] = []
    evidence_ids = {_identity(r) for r in evidence_roots}
    for key, words in phrases:
        if key != number:
            continue
        parts = _activity_parts(words)
        if not parts:
            limits.append(global_max)
        for activity in parts:
            ids = {_identity(r) for r in activity}
            if not ids <= evidence_ids:
                limits.append(0)
            else:
                starts = [start for start, roots in blocks if start is not None and ids & {_identity(r) for r in roots}]
                limits.append((year - min(starts)) if starts else 0)
    if not limits:
        return global_max
    if any(limit is None for limit in limits):
        return None
    return min(limits)


def find_issues(resume: dict, evidence_text: str, term_names: list[str], present, extra_allowed_text: str = "", today_year: int | None = None) -> list[dict]:
    """Every truth or readability problem in the resume's prose, as [{where, problem, text}].

    evidence_text:       the candidate's Career Profile plus confirmed facts (the only source of truth).
    term_names:          the posting terms the candidate's evidence supports (for the keyword-stuffing check).
    present:             term_in_text(term, text), injected so this module stays free of the pipeline's imports.
    extra_allowed_text:  text whose names are fine to use (the supported posting terms and their evidence)."""
    issues: list[dict] = []
    year = today_year or datetime.date.today().year
    evidence_numbers = {n for n, _, _ in _numbers(evidence_text)}
    evidence_tokens = _token_set(evidence_text) | _token_set(extra_allowed_text) | _MONTHS
    years_seen = [int(y) for y in _YEAR.findall(evidence_text or "")]
    max_years = (year - min(years_seen)) if years_seen else None
    tenure_blocks = _role_blocks(evidence_text or "", year)
    evidence_roots = distinct_roots(evidence_text or "")

    units = prose_units(resume)
    summary_count = units[0]["count"] if units and units[0]["kind"] == "summary" else 0
    if summary_count > MAX_SUMMARY_SENTENCES:
        issues.append({"where": "summary", "problem": f"the summary has {summary_count} sentences; keep it to {MAX_SUMMARY_SENTENCES} or fewer", "text": resume.get("summary", "")})

    # a number elsewhere on the resume (headline) must be true as well
    texts = [(u["where"], u["text"], u["kind"]) for u in units]
    if resume.get("headline"):
        texts.append(("headline", resume["headline"], "headline"))

    for where, text, kind in texts:
        phrases = _tenure_phrases(text)
        for number, plus, is_years in _numbers(text):
            if is_years:
                limit = _tenure_limit(number, phrases, tenure_blocks, evidence_roots, year, max_years)
                try:
                    if limit is not None and float(number) <= limit:
                        continue
                except ValueError:
                    pass
            if number not in evidence_numbers:
                issues.append({"where": where, "problem": f"the figure \"{number}\" is not in the candidate's profile; remove it or use only a figure from the profile", "text": text})

        if kind == "headline":
            continue  # a headline is Title Case throughout; only its figures are checked

        words = _TOKEN.findall(text)
        if kind in ("summary", "bullet"):
            for match in _TOKEN.finditer(text):
                word = match.group(0)
                before = text[: match.start()].rstrip()
                # the first word of a sentence or clause is capitalised for grammar, not because it is a name
                if not before or before[-1] in ".!?:;—–-(" or not word[:1].isupper() or word.lower() in _NAME_CONNECTORS:
                    continue
                if _stem(word) not in evidence_tokens and not word.isdigit():
                    issues.append({"where": where, "problem": f"\"{word}\" is not in the candidate's profile (a name, tool or product they never mentioned); remove it", "text": text})
                    break

        count = _words(text)
        if kind == "summary" and count > MAX_SUMMARY_SENTENCE_WORDS:
            issues.append({"where": where, "problem": f"this summary sentence is {count} words; split or tighten it to {MAX_SUMMARY_SENTENCE_WORDS} or fewer", "text": text})
        if kind == "bullet" and count > MAX_BULLET_WORDS:
            issues.append({"where": where, "problem": f"this bullet is {count} words; tighten it to {MAX_BULLET_WORDS} or fewer", "text": text})
        limit = MAX_TERMS_PER_SUMMARY_SENTENCE if kind == "summary" else MAX_TERMS_PER_BULLET
        stacked = [t for t in term_names if present(t, text)]
        if len(stacked) > limit:
            issues.append({"where": where, "problem": f"{len(stacked)} posting keywords are packed into one {kind == 'summary' and 'sentence' or 'bullet'} ({', '.join(stacked[:6])}); spread them out so it reads naturally, keeping each keyword somewhere", "text": text})
        if len(_DASHES.findall(text)) >= 2:
            issues.append({"where": where, "problem": "two or more dashes in one sentence read as a run-on; use shorter sentences", "text": text})
        long_words: dict[str, int] = {}
        for w in words:
            if len(w) >= 6:
                long_words[_stem(w)] = long_words.get(_stem(w), 0) + 1
        repeated = [w for w, n in long_words.items() if n >= 3]
        if repeated:
            issues.append({"where": where, "problem": f"the word \"{repeated[0]}\" is repeated three times in one sentence", "text": text})
    return issues


# A skill claim: "Experienced in python", "proficient with data review". Its object's content words must be in the evidence (#621).
_SKILL_CLAIM = re.compile(r"\b(?:experienced|experience|proficient|skilled|expertise|knowledge|knowledgeable|fluent|familiar|specialized|specialised)\s+(?:in|with|of|using)\b(.*)", re.I)
_GENERIC_CLAIM_WORDS = {"field", "fields", "industry", "industries", "sector", "area", "areas", "setting", "settings", "environment",
                        "environments", "team", "teams", "people", "general", "various", "different", "many", "wide", "range", "variety",
                        "multiple", "others", "other", "task", "tasks", "tool", "tools", "professional"}


def headline_name_issues(headline_part: str, evidence_text: str) -> list[str]:
    """(#621) The words of one headline phrase the evidence never mentions. A headline is Title Case throughout, so its first word
    is checked too ("Python Specialist" names Python); glue words such as "And" are not names."""
    known = _token_set(evidence_text) | _MONTHS
    known_ids = _identities(_TOKEN.findall(evidence_text or "")) | _identities(_MONTHS)
    return [w for w in _TOKEN.findall(headline_part or "")
            if w[:1].isupper() and not w.isdigit() and w.lower() not in _NAME_CONNECTORS
            and not (_stem(w) in known or _identity(_root(w)) in known_ids)]


def skill_claim_issues(text: str, evidence_text: str) -> list[str]:
    """(#621) The first content word of each skill claim in a sentence that the evidence never mentions ("Experienced in python").
    Plain code, used when there is no term plan. Glue and generic words are not skills."""
    known = _token_set(evidence_text) | _MONTHS
    known_ids = _identities(_TOKEN.findall(evidence_text or "")) | _identities(_MONTHS)
    skip = _STOP_WORDS | _NAME_CONNECTORS | _GENERIC_CLAIM_WORDS
    problems: list[str] = []
    for match in _SKILL_CLAIM.finditer(text or ""):
        for word in _TOKEN.findall(_clause_object(match.group(1))):
            if word.lower() in skip or word.isdigit() or _stem(word) in known or _identity(_root(word)) in known_ids:
                continue
            problems.append(word)
            break
    return problems


def drop_unsourced_bullets(resume: dict, sources: list[dict], own: list[dict] | None = None) -> tuple[dict, list[str]]:
    """A role the candidate gave no description (and no skills) for may not carry bullets: any the AI wrote are invented duties.

    sources: [{"title", "organization", "has_source"}] for each profile role. A resume role is matched by its title and by the
    organization named in its subtitle; a role that matches nothing is left alone. own[i] names the source behind job i when the caller
    already knows it (#720), so a lookalike employer name never counts. Returns a copy of the resume with those bullets emptied, and the
    titles of the roles that were emptied (for the log). Plain code, no AI."""
    emptied: list[str] = []
    experience = []
    for i, job in enumerate(resume.get("experience") or []):
        title = str(job.get("title", "")).strip().lower()
        subtitle = str(job.get("subtitle", "")).lower()
        match = [own[i]] if own is not None else [
            s for s in sources if str(s.get("title", "")).strip().lower() == title and str(s.get("organization", "")).strip().lower() in subtitle]
        if match and not any(s.get("has_source") for s in match) and job.get("bullets"):
            emptied.append(str(job.get("title", "")))
            job = {**job, "bullets": []}
        experience.append(job)
    return {**resume, "experience": experience}, emptied


# ---------------------------------------------------------------------------------------------------------------------
# Evidence, denials and unsupported claims.
#
# Principle: discover the value, preserve the truth, communicate the potential. A posting is a source of RELEVANCE, never of
# facts about the candidate. These checks are plain code (no AI). They trace a claim back to the candidate's own evidence,
# they respect an explicit "No" with its SCOPE (a denied specialised activity is not a denied adjacent one), and they never
# treat a skipped question as a "Yes". Their limits are listed in docs/TRUTHFULNESS.md.
# ---------------------------------------------------------------------------------------------------------------------

_SCOPE_CUT = re.compile(r"\b(?:beyond|other than|as opposed to|rather than|instead of|besides|outside of|outside)\b[^.;?)]*", re.I)

# words that carry no skill or activity on their own (question wording, glue words, generic filler)
_STOP_WORDS = set("""a an and are as at be been but by can could did do does for from had has have how i if in into is it its may me my
of on or our so than that the their them then there these they this those to up us was we were what when where which who why will
with would you your yours ever any some more most other such not no yes also very just like own about over under per via
skill skills experience experienced ability able knowledge work working worked use used using familiar strong good basic simple
including include includes related relevant role roles job jobs position years year day days time times level levels type types
required preferred mentioned partial missing
directly previously currently daily weekly regularly often helped help provide provided provides provide supported support
""".split())


def _root(word: str) -> str:
    """A light stem: 'handled', 'handling' and 'handle' share one root; 'customers' and 'customer' too. Deliberately simple."""
    w = word.lower()
    for suffix in ("ing", "ed", "es", "s"):
        if w.endswith(suffix) and len(w) - len(suffix) >= 4:
            w = w[: -len(suffix)]
            break
    if w.endswith("e") and len(w) > 4:
        w = w[:-1]
    return w


_STOP_ROOTS = {_root(w) for w in _STOP_WORDS} | _STOP_WORDS
_GENERAL_ROOTS = {_root(w) for w in _GENERAL_WORDS}


def distinct_roots(text: str) -> set[str]:
    """The roots of the words in a text that say something (glue words, filler and one-letter tokens are dropped)."""
    return {r for r in (_root(w) for w in _TOKEN.findall((text or "").lower())) if len(r) > 1 and r not in _STOP_ROOTS}


def is_filler(word: str) -> bool:
    """(#624) A glue, filler or stop word such as "of" or "the". It names nothing, so it may not trace anything, not even by its exact spelling."""
    return (word or "").lower() in _STOP_WORDS


def _scope_text(text: str) -> str:
    """The part of a question the candidate was actually answering: what follows 'beyond ...', 'as opposed to ...' is the
    contrast, not the subject ('video editing (beyond simple screen recording)' does not deny screen recording)."""
    return _SCOPE_CUT.sub(" ", text or "")


def denials_from_history(qa_history) -> list[dict]:
    """The gap-interview questions the candidate explicitly answered NO. A skipped or unanswered question is not here and is
    never read as a yes either; detail (free text) answers are not denials."""
    denials = []
    for entry in qa_history or []:
        if not isinstance(entry, dict) or str(entry.get("type", "yes_no")) == "detail":
            continue
        if str(entry.get("answer", "")).strip().lower() != "no":
            continue
        question = str(entry.get("question", "")).strip()
        if question:
            denials.append({"question": question, "category": str(entry.get("category", "") or "")})
    return denials


def denied_by(term: str, denials: list[dict]) -> dict | None:
    """The denial that covers a posting term, or None. A term is covered only when EVERY distinctive word of a multi-word term
    sits inside what the candidate said no to, so 'video editing' is covered by a no to 'video editing software' while
    'collaboration' or 'classroom collaboration' is not. One-word terms are never covered here (the planner judges those)."""
    roots = distinct_roots(term)
    if len(roots) < 2:
        return None
    for denial in denials or []:
        # The gap the question was about ("Video editing (preferred)", "ADDIE or SAM") is the subject of the denial. Only when
        # a question carries no gap name do its own words stand in for it. Matching every word of the whole question would make
        # a no to "ADDIE or SAM instructional design models" wrongly deny the general skill "instructional design".
        subject = distinct_roots(_scope_text(denial.get("category", "")))
        if not subject:
            subject = distinct_roots(_scope_text(denial["question"]))
        # The term must also make up at least half of the subject's distinctive words. A long gap label ("ADDIE or SAM instructional
        # design models") describes the TYPE of thing denied; a general skill that merely sits inside it ("instructional design") is
        # not what was denied. In the live Daniel rerun this over-reach removed the genuine skill "instructional design".
        if roots <= subject and len(roots) * 2 >= len(subject):
            return denial
    return None


# (#720) "Filed equipment inspection forms" is handling paper, not conducting equipment inspections, so a No about the activity does not
# hold that true statement back. The exception is narrow: a plain handling verb, the denied words used only to describe the paperwork, and
# nothing else in the sentence naming them. Anything less clear ("Completed inspection forms", "Managed the inspection files") still counts.
_HANDLED = (r"(?:filed|filing|routed|routing|sorted|sorting|scanned|scanning|archived|archiving|stored|storing|copied|copying|mailed|mailing|"
            r"forwarded|forwarding|indexed|indexing|cataloged|cataloging|catalogued|cataloguing|shelved|shelving|delivered|delivering|"
            r"distributed|distributing)")
_HANDLE = (r"(?:files?|routes?|sorts?|scans?|archives?|stores?|copy|copies|mails?|forwards?|index(?:es)?|catalogs?|catalogues?|shelves?|"
           r"delivers?|distributes?)")  # the present tense counts only where a line starts with it: elsewhere these words are usually nouns
_HANDLED_PAPERWORK = re.compile(
    rf"(?:\b{_HANDLED}\b|^\W*{_HANDLE}\b)(?:\s+and\s+(?:{_HANDLED}|{_HANDLE})\b)?"
    r"(?P<about>(?:\s+[\w'\u2019-]+){0,6}?)\s+(?:forms?|records?|reports?|paperwork|documents?|documentation|files?|logs?|checklists?|certificates?)\b",
    re.I)
_ANOTHER_CLAUSE = re.compile(r"\b(?:and|or|then|after|before|while|when|from|by)\b", re.I)
_DOING_STEMS = {"condu", "perfo", "carri", "carry"}  # "conduct inspections": the denied thing is the inspections


def handles_paperwork_only(text: str, subject: str) -> bool:
    """True when every mention of a denied subject in this text only describes paperwork the person handled."""
    wanted = _stems(subject) - _DOING_STEMS
    if not wanted:
        return False
    described: set[str] = set()
    rest, last = [], 0
    for m in _HANDLED_PAPERWORK.finditer(text or ""):
        if _ANOTHER_CLAUSE.search(m.group("about")):
            continue
        described |= _stems(m.group("about"))
        rest.append(text[last:m.start()])
        last = m.end()
    rest.append((text or "")[last:])
    return wanted <= described and not _stems(" ".join(rest)) & _stems(subject)


def find_conflicts(denials: list[dict], confirmed_facts: list) -> list[dict]:
    """A confirmed fact that says again what the candidate denied. Neither statement is silently overridden: the conflict is
    reported so the candidate can clarify.

    The comparison is against the SUBJECT of the denial (the gap it was named for, such as "Video editing"), the same scope
    denied_by uses, and needs two shared distinctive words (one when the subject has only one). Comparing a fact with the whole
    question wrongly flagged a true fact about assessments tracked in Google Sheets as conflicting with a No about "other software
    to build digital learning content", because they shared the incidental words "based", "google" and "learn".

    (#677) A denial with no gap name is compared by its question's subject (denial_subject), and needs as many shared words as that
    subject has, up to three. The old fixed three could never be met by a one- or two-word subject, so such a conflict was missed.
    A one-word subject, such as a gap name "Photoshop" or a capitalized question word, conflicts on that word. A denial that names no
    specific qualification (denial_review) is not compared."""
    conflicts = []
    for fact in confirmed_facts or []:
        text = str((fact or {}).get("bullet_text", ""))
        fact_roots = distinct_roots(text)
        for denial in denials or []:
            found = denial_subject(denial)
            if found["mode"] not in ("word", "phrase") or handles_paperwork_only(text, found["subject"]):
                continue
            subject = distinct_roots(found["subject"])
            need = min(2, len(subject)) if found["kind"] == "gap" else min(3, len(subject))
            shared = fact_roots & subject
            if shared and len(shared) >= need:
                conflicts.append({"fact": text, "denied_question": str(denial.get("question") or denial.get("category") or ""),
                                  "shared": sorted(shared)})
                break
    return conflicts


# (#677) The words that frame a question and say nothing about its subject: "Have you ever done ...?", "Do you have any experience with ...?"
_QUESTION_FRAME = {
    "have", "has", "had", "do", "does", "did", "you", "your", "ever", "any", "done", "doing", "been", "be", "are", "is", "were", "was",
    "experience", "experienced", "worked", "working", "work", "use", "used", "using", "with", "of", "in", "for", "a", "an", "the", "some",
    "familiar", "knowledge", "skill", "skills", "kind", "kinds", "type", "types", "sort", "this", "that", "these", "those",
}
# (#677) Gap names that name no qualification. A denial whose gap name holds only these words is matched by its question instead.
_AMBIGUOUS_SUBJECT_ROOTS = _GENERAL_ROOTS | {_root(w) for w in (
    "general", "other", "others", "misc", "miscellaneous", "various", "additional", "more", "none", "unknown", "anything", "items",
    "skills", "skill", "experience", "tools", "tool", "software", "technology", "technologies", "knowledge", "concepts", "methods",
    "processes", "areas", "topics")}


def denial_subject(denial: dict) -> dict:
    """(#677) What a No answer is about, as {"subject", "kind", "mode"}.

    kind "gap": the gap name names something ("Video editing (preferred)" gives "Video editing"). A generic label such as "Other"
    does not, and falls through to the question. kind "question": the question's subject, without its framing ("Have you ever done
    video editing?" gives "video editing").

    mode "word": one distinctive word, matched as a whole word. A gap name, or a question's word that is capitalized inside the
    question ("Photoshop"), is matched this way. mode "phrase": several words, matched as the phrase or by a paraphrase that
    covers every distinctive word. mode "review": nothing names a qualification, or a question's only word is lowercase and could be
    ordinary wording ("taught"). A review denial is not matched against the résumé; it is listed for the member to check (denial_review)."""
    gap = " ".join(_TOKEN.findall(_scope_text(str(denial.get("category") or ""))))
    if any(root not in _AMBIGUOUS_SUBJECT_ROOTS for root in distinct_roots(gap)):
        return {"subject": gap, "kind": "gap", "mode": "word" if len(distinct_roots(gap)) == 1 else "phrase"}
    words = _TOKEN.findall(_scope_text(str(denial.get("question") or "")))
    start, end = 0, len(words)
    while start < end and words[start].lower() in _QUESTION_FRAME:
        start += 1
    while end > start and words[end - 1].lower() in _QUESTION_FRAME:
        end -= 1
    subject = " ".join(words[start:end])
    roots = distinct_roots(subject)
    if not roots:
        return {"subject": "", "kind": "question", "mode": "review"}
    if len(roots) > 1:
        return {"subject": subject, "kind": "question", "mode": "phrase"}
    capitalized = start > 0 and words[start][:1].isupper()  # the first word of a question is capitalized whatever it is
    return {"subject": subject, "kind": "question", "mode": "word" if capitalized else "review"}


def denied_subjects(denials: list[dict] | None) -> list[dict]:
    """(#677) The subjects the candidate's No answers name, each once, in the order asked. The résumé is checked against these on both
    the planned and the unavailable-plan paths. Denials that name nothing specific are left to denial_review."""
    subjects: list[dict] = []
    seen: set[str] = set()
    for denial in denials or []:
        found = denial_subject(denial)
        if found["mode"] in ("word", "phrase") and found["subject"].lower() not in seen:
            seen.add(found["subject"].lower())
            subjects.append(found)
    return subjects


def denial_review(denials: list[dict] | None) -> list[dict]:
    """(#677) The No answers that name no specific qualification. They are not matched, so they are listed in claim_review for the member
    to check by hand, instead of being struck on a guess or passed silently. Returned in the shape find_claim_issues uses."""
    return [
        {"where": "denied answer",
         "problem": "a No answer names no specific qualification, so the résumé was not checked against it; check the résumé for it by hand",
         "text": str(denial.get("question") or denial.get("category") or "")}
        for denial in denials or [] if denial_subject(denial)["mode"] == "review"
    ]


def sentence_names_denial(text: str, found: dict, evidence_stems: set[str]) -> bool:
    """(#677) Does this text (a sentence, a headline part or a skill) name a denied subject? A single word matches as a whole word. A
    gap-name phrase matches as sentence_claims_term does. A question phrase matches when its words appear in a row, or when the text
    holds every one of its distinctive words, one of them not in the candidate's evidence."""
    subject = found["subject"]
    if handles_paperwork_only(text, subject):
        return False
    if found["mode"] == "word":
        root = next(iter(distinct_roots(subject)))
        return any(_root(w) == root for w in _TOKEN.findall((text or "").lower()))
    if found["kind"] == "gap":
        return sentence_claims_term(text, subject, evidence_stems)
    phrase = [_root(w) for w in _TOKEN.findall(subject.lower())]
    words = [_root(w) for w in _TOKEN.findall((text or "").lower())]
    if any(words[i:i + len(phrase)] == phrase for i in range(len(words) - len(phrase) + 1)):
        return True
    stems = _stems(subject)
    return stems <= _stems(text or "") and bool(stems - evidence_stems)


def find_denied_issues(resume: dict, subjects: list[dict], evidence_text: str = "") -> list[dict]:
    """(#677) Every résumé unit (summary, headline, bullet) that names a denied subject, in the shape find_claim_issues uses."""
    issues: list[dict] = []
    evidence_stems = _stems(evidence_text)
    for where, text in _claim_units(resume):
        for found in subjects:
            if sentence_names_denial(text, found, evidence_stems):
                issues.append({"where": where, "problem": f"denied qualification: \"{found['subject']}\" was answered No; remove it, or say only what the evidence says", "text": text})
                break
    return issues


def _claim_units(resume: dict) -> list[tuple[str, str]]:
    units = [("summary", s["text"]) for s in prose_units(resume) if s["kind"] == "summary"]
    if resume.get("headline"):
        units.append(("headline", resume["headline"]))
    for job in resume.get("experience") or []:
        for bullet in job.get("bullets") or []:
            units.append((f"bullet under \"{job.get('title', '')}\"", str(bullet)))
    return units


def _stems(text: str) -> set[str]:
    """Distinctive words as five-letter stems, so 'regulated'/'regulatory' and 'account'/'accounts' compare equal."""
    return {r[:5] for r in distinct_roots(text)}


def sentence_claims_term(sentence: str, term: str, evidence_stems: set[str]) -> bool:
    """Does this sentence state the unsupported term? Two ways, both plain code:
    (1) the term's own words appear in a row (the exact phrase, case, plural and hyphen insensitive); or
    (2) a PARAPHRASE: the sentence uses most of the term's distinctive words (at least two, and two thirds of them) and at least one
        of those shared words is NOT in the candidate's own evidence. A sentence made of the candidate's own words is never flagged
        by (2), so genuine adjacent experience that happens to share a word with a denied term is left alone."""
    if handles_paperwork_only(sentence, term):
        return False
    words = [_root(w) for w in _TOKEN.findall(term.lower())]
    normalized = " ".join(_root(w) for w in _TOKEN.findall(sentence.lower()))
    if len(distinct_roots(term)) >= 2 and f" {' '.join(words)} " in f" {normalized} ":
        return True
    term_stems = _stems(term)
    if len(term_stems) < 2:
        return False
    overlap = term_stems & _stems(sentence)
    need = max(2, -(-2 * len(term_stems) // 3))
    return len(overlap) >= need and bool(overlap - evidence_stems)


def find_claim_issues(resume: dict, unsupported_terms: list[str], evidence_text: str = "") -> list[dict]:
    """Every sentence that states a qualification the candidate's evidence does not establish: a posting term the planner marked
    'none' (or the candidate denied), written out or paraphrased, in the summary, headline or a bullet. Only multi-word terms are
    checked, so a legitimate common word is never flagged. Returns [{where, problem, text}] in the shape find_issues uses."""
    issues = []
    evidence_stems = _stems(evidence_text)
    for where, text in _claim_units(resume):
        for term in unsupported_terms:
            if sentence_claims_term(text, term, evidence_stems):
                issues.append({"where": where, "problem": f"unsupported claim: \"{term}\" is not established by the candidate's evidence; remove it, or say only what the evidence says (do not swap in another unsupported claim)", "text": text})
                break
    return issues


# ---- verbs the writer must not upgrade ---------------------------------------------------------------------------------------
# A stronger verb the candidate's own words never use, next to a weaker verb they DID use ("produced" when they said "recorded"),
# changes what they did. Reported for review, never silently rewritten (a swap would often break the sentence).
_STRONG_VERBS = {
    "produced": ("produc",), "managed": ("manag",), "led": ("led", "lead"), "directed": ("direct",),
    "oversaw": ("oversaw", "oversee", "oversight"), "owned": ("own",), "spearheaded": ("spearhead",),
    # responsibility and relationship verbs: doing the work, or supervising / guiding / mentoring people, is more than helping or working beside them
    "performed": ("perform",), "executed": ("execut",), "supervised": ("supervis",), "guided": ("guid",), "mentored": ("mentor",),
    "coordinated": ("coordinat",), "administered": ("administ",),
    # hands-on setup of systems: discussing, observing, training on or assisting with them is not configuring them (#620)
    "configured": ("configur",),
    # building a working system: discussing, planning or observing it is not having implemented it (#621)
    "implemented": ("implement",),
}
_WEAK_STEMS = {
    "produced": ("record", "film"),
    "managed": ("assist", "help", "support", "contribut"),
    "led": ("assist", "help", "support", "contribut"),
    "directed": ("assist", "help", "support", "contribut"),
    "oversaw": ("assist", "help", "support", "contribut"),
    "owned": ("assist", "help", "support", "contribut"),
    "spearheaded": ("assist", "help", "support", "contribut"),
    "performed": ("assist", "help", "support", "contribut", "observ", "shadow", "particip"),
    "executed": ("assist", "help", "support", "contribut", "observ", "shadow", "particip"),
    "administered": ("assist", "help", "support", "contribut"),
    "coordinated": ("assist", "help", "support", "contribut"),
    "supervised": ("assist", "help", "support", "contribut", "coordinat", "collaborat", "alongside"),
    "guided": ("assist", "help", "support", "contribut", "coordinat", "collaborat", "alongside"),
    "mentored": ("assist", "help", "support", "contribut", "coordinat", "collaborat", "alongside"),
    "configured": ("discuss", "observ", "shadow", "particip", "train", "introduc", "overview", "exposure", "familiar", "assist", "help", "support", "contribut"),
    "implemented": ("discuss", "observ", "shadow", "particip", "train", "introduc", "overview", "exposure", "familiar", "assist", "help", "support", "contribut", "plan", "propos"),
}
_WORD = re.compile(r"[a-z][a-z'-]*")


def verb_upgrades(resume_data: dict, evidence_text: str) -> list[dict]:
    """Sentences that use a strong verb the evidence never uses while the evidence does use a weaker verb for the same kind of work."""
    evidence_words = set(_WORD.findall(str(evidence_text or "").lower()))

    def established(strong: str) -> bool:
        stems = _STRONG_VERBS[strong]
        return any((w == s) if s == "led" else w.startswith(s) for w in evidence_words for s in stems)

    def weaker_used(strong: str) -> str:
        for stem in _WEAK_STEMS[strong]:
            for w in sorted(evidence_words):
                if w.startswith(stem):
                    return w
        return ""

    found: list[dict] = []
    evidence_sentences = _evidence_sentences(evidence_text)

    def weaker_for_activity(sentence: str, strong: str) -> str:
        """The strong verb IS used somewhere in the evidence, but the evidence sentences about THIS activity (they share its numbers and at
        least two of its words) only use a weaker verb: "Managed file testing" when the candidate "assisted with file testing" and managed
        something else. Returns that weaker verb, or "" when the activity is not clearly described or the strong verb is used for it."""
        numbers = {n[0] for n in _numbers(sentence)}
        own_roots = {r[:4] for r in distinct_roots(sentence) - distinct_roots(strong)}
        about, weak = [], ""
        for candidate in evidence_sentences:
            cand_words = _WORD.findall(candidate.lower())
            if not numbers <= {n[0] for n in _numbers(candidate)} or len(own_roots & {r[:4] for r in distinct_roots(candidate)}) < 2:
                continue
            about.append(candidate)
            if any((w == s) if s == "led" else w.startswith(s) for w in cand_words for s in _STRONG_VERBS[strong]):
                return ""  # the evidence uses the strong verb for this very activity
            weak = weak or next((w for w in cand_words if any(w.startswith(x) for x in _WEAK_STEMS[strong])), "")
        return weak if about else ""

    def check(text, where):
        for sentence in [x for x in _SENTENCE_SPLIT.split(str(text or "").strip()) if x.strip()]:
            words = set(_WORD.findall(sentence.lower()))
            for strong in _STRONG_VERBS:
                if strong in words:
                    weak = weaker_used(strong) if not established(strong) else weaker_for_activity(sentence, strong)
                    if weak:
                        found.append({"where": where, "text": sentence.strip(), "written": strong, "evidence_verb": weak,
                                      "problem": f"\"{strong}\" is stronger than the candidate's own wording (\"{weak}\"); use their verb or confirm it"})

    check(resume_data.get("summary"), "summary")
    for job in resume_data.get("experience") or []:
        for bullet in job.get("bullets") or []:
            check(bullet, f"bullet under \"{job.get('title', '')}\"")
    return found


# ---- restoring or holding an upgraded verb ------------------------------------------------------------------------------------
# One verb can stand in for another only when both read the same way in the sentence ("Produced 60 videos" / "Recorded 60 videos").
_INTERCHANGEABLE = {("produced", "recorded"), ("produced", "filmed")}
_HELD_SENTENCE_MAX_WORDS = 25


def candidate_answers_text(qa_history) -> str:
    """What the candidate typed in the interview (detail answers). Yes/no answers and skips say nothing about wording, and the
    questions are the tool's, not the candidate's."""
    out = []
    for entry in qa_history or []:
        if isinstance(entry, dict) and str(entry.get("type", "yes_no")) == "detail":
            answer = str(entry.get("answer", "") or "").strip()
            if answer and answer.lower() != "skip":
                out.append(answer)
    return "\n".join(out)


def _evidence_sentences(text: str) -> list[str]:
    sentences = []
    for line in str(text or "").split("\n"):
        line = re.sub(r"^\s*[-*\u2022]\s*", "", line).strip()
        sentences += [s.strip() for s in _SENTENCE_SPLIT.split(line) if s.strip()]
    return sentences


def _same_case(word: str, model: str) -> str:
    return word.capitalize() if model[:1].isupper() else word


def resolve_verb_upgrades(resume_data: dict, trusted_evidence: str) -> tuple[dict, list[dict], list[dict]]:
    """For each sentence that uses a stronger verb than the evidence does (verb_upgrades):
      - RESTORE it when ONE evidence sentence unambiguously describes the same activity (it has the weaker verb, every number of
        the line, and at least two of its other words): the verb is swapped when the two read the same way, otherwise the line is
        replaced by the candidate's own short sentence. Nothing else about the line is guessed.
      - HOLD it out of the résumé when no single such evidence sentence exists, so unverified wording is never presented as
        verified. A held line is kept in the returned list (word for word) so the candidate can confirm or correct it.
    Returns (resume, restored, held). Stronger wording the evidence supports is never touched."""
    evidence = _evidence_sentences(trusted_evidence)
    restored: list[dict] = []
    held: list[dict] = []

    def matches(sentence: str, strong: str) -> list[str]:
        numbers = {n[0] for n in _numbers(sentence)}
        own_roots = {r[:4] for r in distinct_roots(sentence) - distinct_roots(strong)}  # four letters, so plan / planning / planned agree
        found = []
        for candidate in evidence:
            words = _WORD.findall(candidate.lower())
            if not any(w.startswith(stem) for w in words for stem in _WEAK_STEMS[strong]):
                continue
            if not numbers <= {n[0] for n in _numbers(candidate)}:
                continue
            if len(own_roots & {r[:4] for r in distinct_roots(candidate)}) < 2:
                continue
            if candidate not in found:
                found.append(candidate)
        return found

    def fix(sentence: str, where: str) -> str:
        current = sentence
        for _ in range(3):
            flags = verb_upgrades({"summary": current, "experience": []}, trusted_evidence)
            if not flags:
                return current
            strong = flags[0]["written"]
            found = matches(current, strong)

            def weak_in(sentence: str) -> str:
                return next((w for w in _WORD.findall(sentence.lower()) if any(w.startswith(x) for x in _WEAK_STEMS[strong])), "")

            same_shape = next((weak_in(f) for f in found if (strong, weak_in(f)) in _INTERCHANGEABLE), "")
            if same_shape:  # the evidence has the weaker verb on the same activity: only the one word changes
                changed = re.sub(rf"\b{strong}\b", lambda m: _same_case(same_shape, m.group(0)), current, count=1, flags=re.I)
                basis = f"\"{strong}\" restored to the candidate's own \"{same_shape}\""
            elif len(found) == 1 and _words(found[0]) <= _HELD_SENTENCE_MAX_WORDS and weak_in(" ".join(_WORD.findall(found[0].lower())[:1])):
                changed = found[0].rstrip(" .") + "."
                basis = "replaced by the candidate's own sentence"
            else:
                held.append({"where": where, "text": sentence.strip(), "written": strong, "evidence_verb": flags[0]["evidence_verb"],
                             "problem": "no single sentence in the candidate's own words describes this activity safely; held for confirmation"})
                return ""
            restored.append({"where": where, "before": current.strip(), "after": changed.strip(), "basis": basis})
            current = changed
        held.append({"where": where, "text": sentence.strip(), "written": "", "evidence_verb": "", "problem": "could not be restored safely; held for confirmation"})
        return ""

    def keep(text: str, where: str) -> str:
        sentences = [x for x in _SENTENCE_SPLIT.split(str(text or "").strip()) if x.strip()]
        return " ".join(s for s in (fix(x.strip(), where) for x in sentences) if s)

    out = dict(resume_data)
    if out.get("summary"):
        out["summary"] = keep(out["summary"], "summary")
    experience = []
    for job in out.get("experience") or []:
        bullets = []
        for bullet in job.get("bullets") or []:
            text = keep(str(bullet), f"bullet under \"{job.get('title', '')}\"")
            if text:
                bullets.append(text)
        experience.append({**job, "bullets": bullets})
    out["experience"] = experience
    return out, restored, held
