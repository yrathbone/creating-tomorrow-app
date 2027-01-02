"""Education and certifications on a generated resume must come from the member's own saved records (#631, N10 / N10G; #632).

A model can write a certification or degree the member never saved ("Forklift Operator Certification", "Bachelor of Science in
Logistics"). This module is plain code: no AI and no database. It keeps an education line only when its meaningful words all appear
in one saved education record, and the degree levels, credential type, in-progress status and school it states are the record's. It keeps a
certification line only when its meaningful words all appear in one saved certification record, with the same type and status. Everything
else is removed and returned, so the caller can report it.

Abbreviations are read the same way on both sides ("BS", "Univ.", "Admin", an acronym such as "PMP" or "PMI" built from a saved name or
issuer), and a possessive is one word ("Bachelor's", "Bachelor’s"), so a real credential worded differently still matches. Nothing is inferred:
a line that states a degree level, a type or a status the record does not show, a year it does not show, or a school, issuer or subject it
does not show is removed. A school or issuer word is accepted only with the full name it belongs to, so it cannot stand in for the subject.

On a certification, "current", "currently", "active" and "valid" state that the credential is valid now (#633, #634). That is not an in-progress
status, so an earned certification is not unfinished because of it. The claim is kept only when the member's own saved name or date states it,
and an expired or lapsed record does not state it. A date alone never supplies it. On an education record "current" still means in progress.

A negated status ("Not current", "No longer valid", "Not expired") is kept only when the same saved record states that same proposition in its
own name or date, so a bare "not" from another field ("Not provided") cannot support it (#639, #640). A double negation ("Not not current") reverses
the member's words, so it is removed. So is a line whose negation is split by punctuation ("Not (not current)", "No longer (current)"): the words
can be read two ways, so they are held (#640). A saved issuer is removed whole, punctuation included, before the words are read, so "No Valid
Institute, Inc." is an issuer and not a negative status (#640). A dotted acronym in an issuer is one identity with its undotted form, so
"Active S.A.F.E. Council" is the issuer "Active SAFE Council" (#641). An issuer that directly follows a negation word ("Not. Active Safety
Council") is not removed, so the negation keeps its meaning (#641).

A bare lapsed status ("expired", "lapsed", "revoked", "inactive", "ended") is kept only when the same saved record states that word affirmatively in
its own name or date. A negated occurrence ("Not expired") is not that evidence, so a line that says "expired" alone is removed for a record that
says only "Not expired" (#641).

A status word inside a saved issuer is not split from the rest of that issuer by a clause break the issuer does not contain (#642). In "First Aid
Certification; Active; S.A.F.E. Council; 2024" the word "Active" is a separately delimited claim, so it is not removed as issuer text, and a record
that says "Not active" does not support it. The same line keeps "Active S.A.F.E. Council" when the issuer is written without a break between its
words, and a comma or semicolon the saved issuer itself contains stays part of the issuer.

A saved issuer that is one currency or lapsed word ("Active", "Expired") is removed from a line only where "from" or "by" introduces it ("First Aid
Certification from Active"), so "First Aid Certification, Active" keeps "Active" as a claim (#643). The same rule applies to the saved record's own
name and date. Multi-word issuers are unchanged.
"""
import copy
import re

_TOKEN = re.compile(r"[a-z0-9]+")
# Straight, curly and modifier-letter apostrophes join a word, so "Bachelor's" and "Bachelor’s" read as one word, not as "bachelor" and "s".
_APOSTROPHE = re.compile("['\u2018\u2019\u02bc`\u00b4]")

# Words that carry no credential content on their own (glue words; the section already says what kind of entry it is).
_FILLER = frozenset("""a an and of in for the with at from on to by credential""".split())

# Credential types (#632). A line that names a type the record does not show is removed: a license is not a certification, a course is not
# a degree, a diploma is not a degree. A type word is checked as a type, never as part of the subject or name.
_TYPES = {
    "certification": "certification", "certifications": "certification", "certified": "certification", "certify": "certification",
    "certificate": "certification", "certificates": "certification",
    "license": "license", "licenses": "license", "licensed": "license", "licence": "license", "licences": "license", "licensure": "license",
    "course": "course", "courses": "course",
    "diploma": "diploma", "diplomas": "diploma",
    "degree": "degree", "degrees": "degree",
}

# In-progress status (#632). Completed and in progress are different claims: a line says in progress exactly when the record does.
_PROGRESS = frozenset({"progress", "pursuing", "ongoing", "expected", "anticipated", "enrolled", "candidate", "current"})

# Currency on a certification (#633, #634): the credential is valid now. These words are read as a currency claim, never as content or status.
# An education line or record still reads "current" as in progress.
_CURRENCY = frozenset({"current", "currently", "active", "valid"})

# A record marked expired, lapsed or negated ("not current", "no longer current") does not state currency, even when it also says "current" (#634).
_LAPSED = frozenset({"expired", "lapsed", "revoked", "inactive", "ended", "not", "no", "never", "non"})
_LAPSED_STATUS = frozenset({"expired", "lapsed", "revoked", "inactive", "ended"})

# Degree levels. Only checked for education lines, and only when the line states one. Every level a line states must be the record's.
_LEVELS = {
    "associate": "associate", "associates": "associate", "aa": "associate", "aas": "associate",
    "bachelor": "bachelor", "bachelors": "bachelor", "bs": "bachelor", "bsc": "bachelor", "ba": "bachelor", "bba": "bachelor",
    "master": "master", "masters": "master", "ms": "master", "msc": "master", "ma": "master", "mba": "master", "mfa": "master", "msw": "master",
    "doctor": "doctorate", "doctorate": "doctorate", "phd": "doctorate", "edd": "doctorate",
}

# Degree abbreviations, read as the words they stand for (education lines and records only).
_DEGREE_WORDS = {
    "bs": ("science",), "bsc": ("science",), "ms": ("science",), "msc": ("science",), "ba": ("arts",), "ma": ("arts",),
    "bba": ("business", "administration"), "mba": ("business", "administration"),
}

# Common abbreviations in school, subject and credential names (read the same way everywhere).
_WORDS = {
    "u": ("university",), "univ": ("university",), "coll": ("college",), "admin": ("administration",), "mgmt": ("management",),
    "intl": ("international",), "tech": ("technology",), "eng": ("engineering",), "dept": ("department",), "inst": ("institute",),
}


def _stem(word: str) -> str:
    if len(word) > 3 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


def _words(text) -> list[str]:
    """Lowercase words of a text: dots dropped, apostrophes join a word, so "B.S." reads as "bs" and "Bachelor's" as "bachelors"."""
    return _TOKEN.findall(_APOSTROPHE.sub("", str(text or "").lower()).replace(".", ""))


# A negated status phrase (#637, #639, #640): a negator, optional intermediate words, then one currency or lapsed word. "not current",
# "no longer valid", "never active", "non-current" and "not expired" are each one phrase. The match ends at one status word, so a later status
# word in the same text is a separate claim. Two negators in one phrase ("not not current") are a double negation (#639), never a negation.
_NEGATED_STATUS = re.compile(r"\b(?:not|no|never|non)(?:\s+(?:not|no|never|non|longer|currently|still|now|any|anymore|more))*\s+"
                             r"(?:current|currently|active|valid|expired|lapsed|revoked|inactive|ended)\b")
_NEGATORS = frozenset({"not", "no", "never", "non"})
# Words that can leave a negation open at the end of a clause, and words that can carry it into the start of the next clause (#640).
_NEGATION_EXTENDERS = frozenset({"longer", "currently", "still", "now", "any", "anymore", "more"})
_OPEN_NEGATION = _NEGATORS | _NEGATION_EXTENDERS
_CONTINUE_NEGATION = _NEGATORS | _NEGATION_EXTENDERS | _CURRENCY | _LAPSED_STATUS
# Clause breaks (#637): a currency word is read only within its own clause, so "Not current, Current" keeps the second word as a claim.
_CLAUSE_BREAK = re.compile(r"[,;:()\[\]/|]|\s[-\u2013\u2014]\s")
# The clause-break punctuation and dashes an issuer identity may contain (#642). Between two words of an issuer, a status word is never split from the
# rest of the issuer by one of these unless the saved issuer has the same punctuation itself.
_BREAK_CHARS = frozenset(",;:()[]/|")
_DASHES = frozenset("-\u2013\u2014")
# A one-word saved issuer that is itself a currency or lapsed word (#643), such as "Active" or "Expired". Such an issuer is removed from a line only where
# "from" or "by" introduces it in the same clause (a space, nothing else, between them). Anywhere else the same word is read as a status claim.
_STATUS_ISSUER_WORDS = _CURRENCY | _LAPSED_STATUS
_ISSUER_CONTEXT = re.compile(r"(?<![a-z0-9])(?:from|by)[ \t]+\Z")


# A dotted acronym (#641): standalone letters joined by periods, such as "S.A.F.E." or "U.S.A". Its periods are removed before an issuer is matched,
# as the words are read, so the dotted and undotted forms are one identity. Only standalone letters are joined: "Not. Active" keeps its period.
_ACRONYM = re.compile(r"(?<![a-z0-9])(?:[a-z]\.){2,}[a-z]?(?![a-z0-9])")
_LAST_WORD = re.compile(r"([a-z0-9]+)[^a-z0-9]*\Z")


def _identity_pattern(issuer_phrase: str):
    """The pattern that finds a saved issuer's identity in a line, or None when the issuer has no words (#637, #640, #641, #642).

    The issuer's words are matched in order, with punctuation or spaces between them, so a dotted acronym and its undotted form match alike. Between
    two words, a status word (a currency, lapsed or negation word) is never separated from the rest of the issuer by a clause break the saved issuer
    does not contain: a comma, semicolon, colon, slash, pipe, bracket or spaced dash. Such a break ends a separately delimited status clause, so the
    identity does not reach across it and the status word stays a claim (#642). Every other separator is read as before."""
    words = _words(issuer_phrase)
    if not words:
        return None
    issuer_chars = set(issuer_phrase)
    breaks = "".join(re.escape(char) for char in sorted(_BREAK_CHARS - issuer_chars))
    spaced_dash = "" if _DASHES & issuer_chars else r"(?!\s[-\u2013\u2014]\s)"
    free = r"[^a-z0-9]+"
    restricted = r"(?:" + spaced_dash + r"[^a-z0-9" + breaks + r"])+"
    pattern = re.escape(words[0])
    for previous, current in zip(words, words[1:]):
        separator = restricted if previous in _CONTINUE_NEGATION or current in _CONTINUE_NEGATION else free
        pattern += separator + re.escape(current)
    return re.compile(r"(?<![a-z0-9])" + pattern + r"(?![a-z0-9])")


def _is_status_word_issuer(issuer_phrase: str) -> bool:
    """True when the saved issuer is a single currency or lapsed word, such as "Active" or "Expired" (#643)."""
    words = _words(issuer_phrase)
    return len(words) == 1 and words[0] in _STATUS_ISSUER_WORDS


def _without_issuer(raw: str, issuer_phrase: str) -> str:
    """The raw text with each saved issuer identity removed whole (#637, #640, #641, #642, #643). An identity that directly follows a negation word, through
    only punctuation or spaces ("Not. Active Safety Council", "Not (Active S.A.F.E. Council)"), is kept, because the negation may belong to its
    first word: the words are then read in full, so the negation keeps its meaning and is held or read as a status (#641). A one-word issuer that is a
    status word is removed only where "from" or "by" introduces it (#643); elsewhere the same word is read as a status claim."""
    identity = _identity_pattern(issuer_phrase)
    if identity is None:
        return raw
    introduced_only = _is_status_word_issuer(issuer_phrase)

    def drop(match):
        before = _LAST_WORD.search(match.string[:match.start()])
        if before and before.group(1) in _OPEN_NEGATION:
            return match.group(0)
        if introduced_only and not _ISSUER_CONTEXT.search(match.string[:match.start()]):
            return match.group(0)
        return " "

    return identity.sub(drop, raw)


def _issuer_phrase(issuer) -> str:
    """The saved issuer as the identity match reads it (#642): lowercase, possessive apostrophes joined, dotted acronyms joined, and the issuer's own
    punctuation kept, so a clause break the issuer does not have can be told apart from one it does. The words are the same as _words() reads."""
    return _ACRONYM.sub(lambda match: match.group(0).replace(".", ""), _APOSTROPHE.sub("", str(issuer or "").lower())).strip()


def _clauses(text, issuer_phrase: str = ""):
    """The lowercase words of each clause of a text. Dotted acronyms are joined, then the saved issuer's complete identity is removed, punctuation
    included, so a name such as "No Valid Institute, Inc.", "Active Safety Council, Ltd." or "Active S.A.F.E. Council" is read as one identity
    and never as a status (#637, #640, #641, #642)."""
    raw = _ACRONYM.sub(lambda match: match.group(0).replace(".", ""), _APOSTROPHE.sub("", str(text or "").lower()))
    raw = _without_issuer(raw, issuer_phrase)
    for clause in _CLAUSE_BREAK.split(raw):
        yield " ".join(_words(clause))


def _negator_count(phrase: str) -> int:
    """How many negators a negated status phrase carries before its status word (#639)."""
    return sum(1 for word in phrase.split()[:-1] if word in _NEGATORS)


def _proposition(phrase: str) -> str:
    """The status a negated phrase states, normalized so the same proposition compares equal: "non" reads as "not" and "currently" as
    "current". The negator and the temporal words are kept, so "no longer valid" and "not current" are different propositions (#640)."""
    return " ".join("not" if word == "non" else "current" if word == "currently" else word for word in phrase.split())


def _double_negated(words: str) -> bool:
    """True when a clause holds a negated status phrase with two negators ("not not current"). Two negations reverse the member's own words,
    so the clause is never read as a negation (#639)."""
    return any(_negator_count(match.group(0)) >= 2 for match in _NEGATED_STATUS.finditer(words))


def _ambiguous(text, issuer_phrase: str = "") -> bool:
    """True when the member's words can be read two ways (#640), so no status is stated: a clause holds two negators in one phrase, or a
    negator or open negation ends a clause and the next clause carries it on ("Not (not current)", "No longer (current)"). Such a text is held."""
    clauses = [words for words in _clauses(text, issuer_phrase) if words]
    for index, words in enumerate(clauses):
        if _double_negated(words):
            return True
        if index and clauses[index - 1].split()[-1] in _OPEN_NEGATION and words.split()[0] in _CONTINUE_NEGATION:
            return True
    return False


def _claims_currency(text, issuer_phrase: str = "") -> bool:
    """True when a text says the credential is valid now (#634, #637). The check reads each clause on its own, drops the saved issuer identity,
    and does not count a single negated phrase such as "Not current". A double negation is kept as the positive wording it reverses (#639).
    Nothing is inferred: only the member's own words count."""
    for words in _clauses(text, issuer_phrase):
        stripped = _NEGATED_STATUS.sub(lambda m: m.group(0) if _negator_count(m.group(0)) >= 2 else " ", words)
        if any(raw in _CURRENCY for raw in stripped.split()):
            return True
    return False


def _lapsed_claims(text, issuer_phrase: str = "") -> set[str]:
    """The lapsed status words a text states on their own (#641): "expired" in "Expired 2024", but not in "Not expired", "No longer expired",
    "Non-expired" or "Never expired", and not in the saved issuer. A double negation keeps the word it reverses, as _claims_currency does. A
    saved record whose own text is ambiguous states none (see saved_credentials)."""
    found: set[str] = set()
    for words in _clauses(text, issuer_phrase):
        stripped = _NEGATED_STATUS.sub(lambda m: m.group(0) if _negator_count(m.group(0)) >= 2 else " ", words)
        found.update(raw for raw in stripped.split() if raw in _LAPSED_STATUS)
    return found


def _status_keys(text, issuer_phrase: str = "") -> set[str]:
    """The negated status propositions a text states, one per phrase, normalized ("not current", "no longer valid", "not expired") (#640).
    A text that is ambiguous states none."""
    if _ambiguous(text, issuer_phrase):
        return set()
    return {_proposition(match.group(0)) for words in _clauses(text, issuer_phrase) for match in _NEGATED_STATUS.finditer(words)}


def _currency(text) -> bool:
    """True when a certification field says the credential is valid now (#634), read by _claims_currency (#637). The words are the member's own."""
    return _claims_currency(text)


def _lapsed(text) -> bool:
    """True when a certification field says the credential has expired or lapsed (#634)."""
    return any(raw in _LAPSED for raw in _words(text))


def _read(text, degree: bool, certification: bool = False) -> tuple[set[str], set[str], set[str], bool]:
    """(meaningful words, degree levels, credential types, in-progress flag) of one line or one saved field. Levels are read in degree mode only.
    In certification mode currency words are not content or status; _currency() reads them (#633, #634)."""
    content: set[str] = set()
    levels: set[str] = set()
    types: set[str] = set()
    progress = False
    for raw in _words(text):
        if degree and raw in _LEVELS:
            levels.add(_LEVELS[raw])
            if raw in _DEGREE_WORDS:
                content.update(_DEGREE_WORDS[raw])
            continue
        if degree and raw in _DEGREE_WORDS:
            content.update(_DEGREE_WORDS[raw])
            continue
        if raw in _TYPES:
            types.add(_TYPES[raw])
            continue
        if certification and raw in _CURRENCY:
            continue  # a currency claim is read by _currency(), never as status or as a word the record must show (#633, #634)
        if raw in _PROGRESS:
            progress = True
            continue
        if raw in _FILLER:
            continue
        for word in _WORDS.get(raw, (raw,)):
            content.add(_stem(word))
    return content, levels, types, progress


def _initials(text, certification: bool = False) -> set[str]:
    """The acronym of a multi-word name, e.g. "Project Management Institute" -> "pmi". Glue, type and status words are not counted.
    On a certification the currency words are not counted either (#634)."""
    glue = _FILLER | set(_TYPES) | _PROGRESS | (_CURRENCY if certification else frozenset())
    words = [w for w in _words(text) if w not in glue]
    return {"".join(w[0] for w in words)} if len(words) > 1 else set()


def saved_credentials(education, certifications) -> list[dict]:
    """The member's saved records, reduced to what the check needs. "content" is every meaningful word of every saved field: the only evidence
    a line can use. "levels", "types" and "progress" are what the record shows. "borrowable" is the school or issuer words that a line may use
    only together with the full school or issuer name (#632). "currency" is True only when the member's own certification name or date says the
    credential is valid now, and no field says it expired or lapsed (#634). A date alone never sets it. "negated" is the set of negated status
    propositions the member's own name or date states, each with its negator (#639, #640); it is empty when those words are ambiguous."""
    saved: list[dict] = []
    for e in education or []:
        if not isinstance(e, dict):
            continue
        degree, field, school, year = (e.get("degree"), e.get("field_of_study"), e.get("institution"), e.get("graduation_date"))
        head = " ".join(str(p).strip() for p in (degree, field) if p and str(p).strip())
        text = ", ".join(str(p).strip() for p in (head, school, year) if p and str(p).strip())
        if not text:
            continue
        subject, levels, types, progress = set(), set(), set(), False
        for part, is_degree in ((degree, True), (field, False)):
            words, found_levels, found_types, found_progress = _read(part, is_degree)
            subject |= words
            levels |= found_levels
            types |= found_types
            progress = progress or found_progress
        school_words = _read(school, False)[0]
        year_words, _, _, year_progress = _read(year, False)
        content = subject | school_words | year_words | _initials(school)
        saved.append({"kind": "education", "text": text, "content": content, "levels": levels,
                      "types": types or ({"degree"} if levels else set()), "progress": progress or year_progress,
                      "borrowable": school_words - subject - year_words, "currency": False, "negated": set()})
    for c in certifications or []:
        if not isinstance(c, dict):
            continue
        name, issuer, date = c.get("name"), c.get("issuer"), c.get("date")
        text = str(name or "").strip()
        if not text:
            continue
        issuer_phrase = _issuer_phrase(issuer)  # #637, #640, #642: the saved issuer identity is removed whole before any status is read
        name_words, _, name_types, name_progress = _read(name, False, certification=True)
        issuer_words = _read(issuer, False, certification=True)[0]
        date_words, _, _, date_progress = _read(date, False, certification=True)
        content = name_words | issuer_words | date_words | _initials(name, True) | _initials(issuer, True)
        currency = (_currency(name) or _currency(date)) and not (_lapsed(name) or _lapsed(date))
        # #639, #640: a negated status counts only as the proposition this same record states in its own name or date. If either field is
        # ambiguous, the record states no negated status at all.
        conflict = _ambiguous(name, issuer_phrase) or _ambiguous(date, issuer_phrase)
        negated = set() if conflict else _status_keys(name, issuer_phrase) | _status_keys(date, issuer_phrase)
        # #641: a bare lapsed status counts only when this same record states that word affirmatively in its own name or date. A record whose
        # own text is ambiguous states none, so a negated occurrence ("Not expired") is never evidence of an affirmative lapsed status.
        lapsed = set() if conflict else _lapsed_claims(name, issuer_phrase) | _lapsed_claims(date, issuer_phrase)
        saved.append({"kind": "certification", "text": text, "content": content, "levels": set(),
                      "types": name_types or {"certification"}, "progress": name_progress or date_progress,
                      "borrowable": issuer_words - name_words - date_words, "currency": currency, "negated": negated,
                      "lapsed": lapsed, "issuer_phrase": issuer_phrase})
    return saved


def _supported(line: str, kind: str, saved: list[dict]) -> bool:
    degree = kind == "education"
    content, levels, types, progress = _read(line, degree, certification=kind == "certification")
    if not content:
        return False  # a bare credential word ("Certification") names nothing
    for record in saved:
        if record["kind"] != kind or not content <= record["content"]:
            continue
        issuer_phrase = record.get("issuer_phrase", "")
        if kind == "certification":
            # #640: a line whose negation can be read two ways is held, whatever the record says.
            if _ambiguous(line, issuer_phrase):
                continue
            # #639, #640: every negated status the line states must be stated by this same record, as the same proposition. A bare "not" from
            # another field ("Not provided") is not a status, and "Not expired" needs its own "not expired" in this record.
            if not _status_keys(line, issuer_phrase) <= record.get("negated", set()):
                continue
            # #641 (review r5063589690): a bare lapsed status the line states on its own ("expired") needs an affirmative occurrence of that word
            # in this same record's own name or date. "Not expired" in the record is a negated occurrence, so it supports no bare claim.
            if not _lapsed_claims(line, issuer_phrase) <= record.get("lapsed", set()):
                continue
        # "current", "currently", "active" or "valid" must be stated by this record's own name or date (#634). The record's own issuer name
        # is not a claim, and a negated phrase such as "Not current" is not a claim either (#637).
        claims_currency = kind == "certification" and _claims_currency(line, issuer_phrase)
        if claims_currency and not record["currency"]:
            continue
        if not levels <= record["levels"]:
            continue  # a degree level the record does not show; every level the line states is checked, not only the first (#632)
        if not types <= record["types"]:
            continue  # a license, course, diploma or degree the record does not show (#632)
        if progress != record["progress"]:
            continue  # in progress and completed are different claims (#632)
        borrowed = record["borrowable"] & content
        if borrowed and not record["borrowable"] <= content:
            continue  # a school or issuer word used without the full name it belongs to (#632)
        return True
    return False


def filter_credentials(resume: dict, saved: list[dict]) -> tuple[dict, list[str]]:
    """A copy of the resume whose education and certification lines all trace to a saved record of the same kind, and the lines removed.
    An extra section (additional_sections) is not part of a career résumé: the builders never ask for one, so a line in it is moved under
    Education or Certifications when it matches a saved record and removed otherwise, and the section is dropped (#720).
    Other fields are copied unchanged. The input is not changed. Plain code, no AI."""
    out = copy.deepcopy(resume)
    removed: list[str] = []
    for section, kind in (("education", "education"), ("certifications", "certification")):
        if section not in resume:
            continue
        kept = []
        for entry in resume.get(section) or []:
            if isinstance(entry, str) and _supported(entry, kind, saved):
                kept.append(entry)
            else:
                removed.append(entry if isinstance(entry, str) else str(entry))
        out[section] = kept
    extra = out.pop("additional_sections", None)
    for block in extra if isinstance(extra, list) else []:
        for entry in (block.get("items") or []) if isinstance(block, dict) else []:
            section = next((name for name, kind in (("certifications", "certification"), ("education", "education"))
                            if isinstance(entry, str) and _supported(entry, kind, saved)), "")
            if not section:
                removed.append(entry if isinstance(entry, str) else str(entry))
            elif entry not in (out.get(section) or []):
                out[section] = [*(out.get(section) or []), entry]
    return out, removed
