"""(#734) The comparison's two requirement lists are the writer's proposal, and the Job Fit grade divides by them. Before a grade is shown,
plain code checks them against the posting and the member's profile. No AI call.

  The posting   each line under a "Requirements" or "Preferred" heading, and what follows "requires", "must have", "prefers" and the like,
                must be named by a row. The posting's own word settles required or preferred.
  The rows      one requirement counts once. The same requirement in both lists, or twice with different results, cannot be graded. "X or Y"
                is one requirement. Figures and level letters tell requirements apart ("2 years" and "5 years", "Class A" and "Class B").
  The source    every row quotes the posting, or at least uses only its words; a requirement of the writer's own invention cannot be graded.
  The evidence  a met or partial row needs the words from the profile that show it. A job title alone, a course, observing, a denial or an
                expired credential shows nothing, and helping shows part. A certificate or licence asked for needs words that name one held.

When a requirement is missing from the lists, names nothing in the posting, or the lists contradict each other, there is no grade, and an
omitted requirement is listed as not yet evidenced. Limits: a posting written as plain prose has no requirement line to check, and whether a
real quote shows a requirement in other words is the writer's judgement, which this does not re-check.

interview_facts() does the same for the gap interview: a drafted fact counts only when it names the answers it came from and they say it.
"""
import datetime
import re

from career import job_fit as jf

# New member-facing wording, which the founder has not approved: a lowered row's explanation, and what is shown instead of a grade.
NOT_YET = "Not yet fully evidenced in your profile."
NOT_GRADED_LEVEL = "Not graded"
NOT_GRADED = "We couldn’t check every requirement in this posting, so this comparison has no grade."
LEVEL_FOR_GRADE = {"A": "High", "B": "High", "C": "Average", "D": "Low"}

# Words that fill a requirement out without naming anything.
_FILLER = {jf._root(w) for w in ("excellent", "proven", "demonstrated", "demonstrable", "solid", "including", "such", "minimum", "least",
                                 "plus", "bonus", "must", "able", "willing", "prior", "previous", "related", "relevant", "equivalent",
                                 "field", "more", "similar", "other", "some", "all", "very", "both", "well", "one", "two", "three", "four",
                                 "five", "also")}
# The scorer's equivalents, folded to one name so "bill reconciliation" and "invoice balancing" are the same row.
_SAME_AS: dict[str, str] = {}
for _root_word, _others in sorted(jf._SYNONYMS.items()):
    for _other in _others:
        _SAME_AS.setdefault(_other, _SAME_AS.get(_root_word, _root_word))

_HEAD_REQUIRED = re.compile(r"^(?:(?:minimum|basic|required|key|essential|job) )?(?:requirements|required(?: qualifications| skills| experience)?|"
                            r"qualifications required|must[- ]?haves?|what you(?:'ll| will)? need|essential (?:skills|criteria))$", re.I)
_HEAD_PREFERRED = re.compile(r"^(?:preferred(?: qualifications| skills| experience| requirements)?|nice[- ]to[- ]haves?|bonus(?: points| skills)?|"
                             r"desired(?: qualifications| skills| experience)?|desirable(?: skills| criteria)?|pluses|a plus)$", re.I)
_BULLET = re.compile(r"^\s*(?:[-*\u2022\u25aa\u2023\u25e6\u00b7]|\d{1,2}[.)])\s+")
_CUE = re.compile(r"\b(?:(?P<required>requires|required:|must have|must:|we need|you(?:'ll| will) need|essential:)|"
                  r"(?P<preferred>prefers|preferred:|nice to have:?|bonus:|a plus:|ideally,?|we(?:'d| would) love))\s*", re.I)
_TRAILING = re.compile(r"\s+(?:is |are )?(?P<kind>required|preferred|a plus|a bonus|desirable|desired)\s*[.!)]*$", re.I)
# Conditions of the job and how to apply: not qualifications a profile can show, so their absence from the lists is not an omission.
_NOT_A_QUALIFICATION = re.compile(r"\b(?:background check|drug (?:test|screen)\w*|work authori[sz]ation|authori[sz]ed to work|eligible to work|"
                                  r"visa|sponsorship|18 years (?:of age|or older)|at least 18|reliable transportation|equal opportunity|e-verify|"
                                  r"vaccin\w+|availab\w+|shifts?|weekends?|holidays?|cover letter|salary|hourly pay|benefits package|to apply)\b", re.I)
_LABEL = re.compile(r"^[A-Z][\w &'/-]{0,30}:\s+\S")  # "About us: ..." starts something else, unless it is itself a cue
_ELABORATION = re.compile(r"^(?:including|such as|etc|e\.g|like|with|both|especially|plus|as well as)\b", re.I)
_LEARNING = jf._LEARNING_WORDS | jf._CREDENTIAL_WORDS | {"degree", "degrees", "bachelor", "bachelors", "master", "masters", "diploma", "ged",
                                                         "graduate", "associate", "associates", "major", "coursework"}
_WATCHED = {"observed", "observing", "observation", "shadowed", "shadowing", "watched", "watching"}
_STUDY_CONTEXT = jf._LIGHT_WORDS - _WATCHED - {"trained", "training", "progress"}
_SERVES_ANOTHER = re.compile(r"\b(?:assistant|aide|secretary|intern|apprentice|liaison|advis[eo]r|deputy|reporting|pa|ea)\s+(?:to|for)\b|"
                             r"\bunder\s+(?:the\s+)?", re.I)
_STUDY_WORDS = {"degree", "degrees", "diploma", "ged", "bachelor", "bachelors", "coursework", "course", "courses", "education"}
_LEVEL_LETTER = re.compile(r"\b(?:class|category|grade|level|tier|type)\s+([a-z])\b")
# Having or keeping a certificate, in the tenses a profile uses, and the words that make it a task about certificates instead.
_HELD_AS_MINE = jf._HOLD_WORDS | {"my", "maintained", "maintaining", "possessed", "got", "kept", "keep", "keeps", "renewed", "received",
                                  "acquired", "attained", "achieved", "retained", "carried", "carry", "carries"}
_PAPERWORK = {"records", "record", "files", "file", "database", "databases", "system", "systems", "tracking", "log", "logs", "documentation",
              "process", "processes", "requirements", "schedule", "schedules", "renewals", "roster", "rosters", "list", "lists", "spreadsheet",
              "audits", "reports", "folders", "forms"}
# Credentials a profile names by their letters or their own word: "Holds a CDL", "Commissioned notary public".
_NAMED_BY_LETTERS = {"cdl", "cpa", "cna", "emt", "pmp", "cissp", "ccna", "cpht", "rn", "lpn", "lvn", "commissioned"}
_SOMEONE_ELSES = {"staff", "team", "teams", "employee", "employees", "volunteer", "volunteers", "student", "students", "trainee", "trainees",
                  "client", "clients", "customer", "customers", "member", "members", "vendor", "vendors", "their", "hires"}
# Between a verb and a certificate, these make it something other than the thing held ("completed training for staff on ... certification").
_NOT_ITS_NAME = _SOMEONE_ELSES | {"for", "on", "about", "to", "toward", "towards", "regarding", "with", "all", "every"}
# Work done with certificates and licences, or knowing about them, is not holding one. "Maintain a current RN license" still asks for it.
_DUTIES = ("managing|processing|preparing|tracking|issuing|verifying|administering|creating|filing|reviewing|renewing|coordinating|checking|"
           "auditing|printing|designing|entering|recording|organi[sz]ing|updating|handling|monitoring")
_DUTY_VERBS = "manage|process|prepare|track|issue|verify|administer|create|review|renew|coordinate|audit|organi[sz]e|update|handle|monitor"
_ABOUT_CREDENTIALS = re.compile(rf"^\W*(?:you\s+)?(?:to\s+)?(?:{_DUTIES}|{_DUTY_VERBS})\b|\bto\s+(?:{_DUTY_VERBS})\b(?=.*\b(?:certif|licen[sc]|"
                                rf"permit|credential))|\b(?:experience|knowledge|familiarity|understanding|skills?|ability|able)\s+"
                                rf"(?:in|with|of|to|{_DUTIES})\b(?=.*\b(?:certif|licen[sc]|permit|credential))", re.I)
# a certificate still being worked for, told by the words just before it ("pursuing", "studying for the") or just after it ("pending")
_WORKING_FOR = (r"\b(?:pursuing|seeking|pending|expected|anticipated|in progress|not yet|candidate for|(?:studying|preparing|training) for|"
                r"(?:working )?towards?)")
_NOT_YET_HELD = re.compile(_WORKING_FOR + r"(?: \S+){0,8}? (?:certif|licen[sc]|permit|credential)|"
                           r"\b(?:certif|licen[sc]|permit|credential)\w*(?: \S+){0,2}? (?:pending|in progress|expected|anticipated|not yet)\b")
_ALSO_WAITED_FOR = re.compile(_WORKING_FOR + r"\b")  # for a part whose certificate word comes later ("pursuing CPR and ... certification")
_RENEWAL = re.compile(r"\b(?:renew|recertif)")
_STATUS_ONLY = re.compile(r"(?:pending|in progress|not yet (?:completed|earned|issued|held)|(?:expected|anticipated)(?: in)?"
                          r"(?: (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)?(?: \d{4})?)$")
# where one thing said about a certificate ends: "holds X and is preparing for Y" is two, "pursuing CPR and AED certification" is one
_HELD_PARTS = re.compile(r"[,;]|\bwhile\b|\band\b(?=\s+(?:is|am|are|was|currently|now|also|i|we|preparing|pursuing|studying|working|seeking)\b)",
                         re.I)
_CREDENTIAL_ASKED = re.compile(r"^\s*(?:(?:a|an|current|valid|active|state|professional)\s+)*(?:certified|licensed|accredited|"
                               r"(?:certification|certificate|licen[sc]e|licensure|permit|credential)s?\s+(?:in|as|for)\b)", re.I)
_MODIFIERS = {"excellent", "strong", "good", "great", "proven", "demonstrated", "solid", "basic", "advanced"}
_FUTURE = {"will", "intend", "intends", "intending", "hope", "hopes", "hoping", "aim", "aims", "aiming", "aspiring"}
# Words that join a drafted sentence together and claim nothing. Every other word in it has to be the member's, or the affirmed question's.
_JOINS = {"a", "an", "and", "the", "of", "to", "in", "on", "at", "by", "for", "from", "with", "as", "into", "onto", "against", "during",
          "while", "through", "across", "within", "between", "each", "every", "per", "their", "its", "his", "her", "my", "our", "this",
          "that", "these", "those", "which", "who", "i", "we", "was", "were", "is", "are", "am", "be", "been", "then", "also",
          "about", "around", "approximately"}  # which only make a figure less exact
_LEADS_IN = {"i", "we", "was", "am", "is", "are", "were", "been", "responsible", "for", "in", "charge", "of", "the", "a", "an"}
# Figures and how often: never the writer's to add. Each form of one meets the others ("daily", "every day").
_FIGURES = {**{w: str(i) for i, w in enumerate(("one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"), 1)},
            **{w: base for base in ("day", "week", "month", "night", "quarter", "year") for w in (base, base + "s", base + "ly")},
            "daily": "day", "annually": "year", "annual": "year", "dozen": "dozen", "dozens": "dozen", "hundred": "hundred",
            "hundreds": "hundred", "thousand": "thousand", "thousands": "thousand",
            **{w: day for day in ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday") for w in (day, day + "s")}}
# "I did it every Friday" states no action of its own: it adds detail to what the question named.
_EMPTY_VERBS = {"did", "do", "does", "was", "were", "am", "is", "are", "have", "had", "has", "been", "would", "could", "usually", "also"}
_ING_NOUNS = {"during", "morning", "evening", "thing", "something", "everything", "anything", "nothing", "spring", "king", "ring"}
_NO_ANSWER = {"", "no", "skip", "none", "n a", "na", "not really", "i dont know", "dont know", "not sure"}


def _plain(text) -> str:
    return " ".join(re.findall(r"[a-z0-9+#]+", str(text or "").lower().replace("\u2019", "").replace("'", "")))


def _ordered(text) -> list[str]:
    """The words in order, as the scorer reads them."""
    return [word for words, _ in jf._segments(str(text or "")) for word in words]


def _roots(text) -> set[str]:
    """The content words of a requirement, by the scorer's light morphology, with equivalents folded together."""
    return {_SAME_AS.get(r, r) for r in jf._components(str(text or "")) if r not in _FILLER and not r.isdigit()}


def _complete(side: str) -> bool:
    """A phrase that can stand as a requirement by itself: two words or more beside "strong", "excellent" and the like."""
    return len([w for w in re.findall(r"[a-z0-9+#']+", side.lower()) if w not in _MODIFIERS]) >= 2


def _split(piece: str) -> list[str]:
    """The requirements one stated piece names. "Paper indexing and invoice reconciliation" and "Python and SQL" are two; "written and verbal
    communication", "health and safety training", "able to lift and carry" and anything offered with "or" are one."""
    piece = re.sub(r"\([^()]{0,200}\)", " ", piece).strip(" .,;:!")
    if re.search(r"\bor\b", piece, re.I):
        parts = [piece]
    else:
        parts = []
        for chunk in re.split(r"[,;]", piece):
            chunk = re.sub(r"^\s*and\s+", "", chunk.strip(" ."))
            if not chunk or _ELABORATION.match(chunk):
                continue
            sides = re.split(r"\s+and\s+", chunk)
            two = (len(sides) == 2 and all(_roots(s) for s in sides) and not re.search(r"\b(?:ability|able) to\b", chunk, re.I)
                   and (all(_complete(s) for s in sides) or all(len(_roots(s)) == 1 for s in sides)))
            if two and jf._shared_head(sides[1]) and not _complete(sides[0]) and not jf._words(sides[0]) & jf._OWN_KIND:
                sides[0] = f"{sides[0]} {jf._shared_head(sides[1])}"  # "CPR and AED certification" asks for two certificates
            parts += sides if two else [chunk]
    return [p.strip() for p in parts if _roots(p) and not _NOT_A_QUALIFICATION.search(p)]


def posting_items(posting: str) -> list[tuple[str, str]]:
    """(text, "required" or "preferred") for each requirement the posting states in so many words."""
    items: list[tuple[str, str]] = []
    section, bulleted, listed, gap = "", False, False, False
    for raw in str(posting or "").replace("\u2019", "'").splitlines():
        line = " ".join(raw.split())  # one space between words: the patterns below stay fast on a pasted wall of spaces
        if not line:
            gap = listed  # a blank line after list items, not the one under the heading
            continue
        is_bullet = bool(_BULLET.match(line))
        bare = _BULLET.sub("", line).strip(" *#_").rstrip(":").strip()
        if _HEAD_REQUIRED.match(bare) or _HEAD_PREFERRED.match(bare):
            section, bulleted, listed, gap = ("required" if _HEAD_REQUIRED.match(bare) else "preferred"), False, False, False
            continue
        if section and not is_bullet and (bulleted or gap or line.endswith(":") or len(bare.split()) > 25 or (_LABEL.match(line) and not _CUE.search(line))):
            section = ""  # the list has ended
        bulleted, listed, gap = bulleted or (bool(section) and is_bullet), listed or bool(section), False
        for sentence in re.split(r"(?<=[.!?])\s+|\s*;\s+(?=(?:preferred|required|nice to have)\b)", _BULLET.sub("", line)):
            cues = list(_CUE.finditer(sentence))
            if cues:
                for i, cue in enumerate(cues):
                    end = cues[i + 1].start() if i + 1 < len(cues) else len(sentence)
                    kind = "required" if cue.group("required") else "preferred"
                    items += [(part, kind) for part in _split(sentence[cue.end():end])]
                continue
            trailing = _TRAILING.search(sentence)
            if trailing:
                kind = "required" if trailing.group("kind").lower() == "required" else "preferred"
                items += [(part, kind) for part in _split(sentence[:trailing.start()])]
            elif section:
                items += [(part, section) for part in _split(sentence)]
    return items


def _kind(requirement) -> str:
    """"credential" or "study" where the words ask for a certificate, licence or degree, which the scorer's content words leave out."""
    words = jf._words(jf._norm(str(requirement or "")))
    return "credential" if words & jf._CREDENTIAL_WORDS else "study" if words & _STUDY_WORDS else ""


def _marks(text) -> frozenset:
    """The figures and level letters that tell one requirement from another: "2 years" and "5 years", "ISO 9001" and "ISO 27001", "Class A"
    and "Class B"."""
    plain = _plain(text)
    words = {_FIGURES[w] for w in plain.split() if _FIGURES.get(w, "").isdigit()}  # "two" is 2
    return frozenset(words.union(re.findall(r"\d+", plain), _LEVEL_LETTER.findall(plain)))


def _same_requirement(first: dict, second: dict, lines: set, others: set) -> bool:
    """Two rows are one requirement when they name the same thing in the same way, or quote the same words of the posting. "CPR experience"
    and "CPR certification" are two, and so are "2 years" and "5 years" of one thing. Rows that answer different lines of the posting
    (`lines` and `others` are the ones each answers) are two; a row that gives no figure otherwise restates the other."""
    one, two = _roots(first["requirement"]), _roots(second["requirement"])
    if not one or not two:
        return _plain(first["requirement"]) == _plain(second["requirement"])
    quote, other = _plain(first.get("source_excerpt")), _plain(second.get("source_excerpt"))
    a, b = _marks(first["requirement"]), _marks(second["requirement"])
    if a and b and not (a <= b or b <= a):  # "3-5 years" and "3 years" may restate one
        return False
    if lines and others:
        if not lines & others:
            return False
    elif a != b and not (quote and other and (f" {quote} " in f" {other} " or f" {other} " in f" {quote} ")):
        return False  # no line of the posting to place them on, and their quotes are about different words
    return one == two and (_kind(first["requirement"]) == _kind(second["requirement"]) or bool(quote) and quote == other)


def _named_by(items: list[tuple[str, str]]) -> list:
    """For each posted item, a test of whether a row names it: its requirement shares the item's telling words, and gives no other figure. Where
    the posting asks for the same subject twice (as experience and as a certificate or degree, or at two figures) it asks in the same way."""
    roots = [frozenset(_roots(text)) for text, _ in items]
    tests = []
    for (text, _), own, target in zip(items, roots, _targets(items)):
        same_subject = [t for (t, _), other in zip(items, roots) if other == own]
        by_marks = len({_marks(t) for t in same_subject}) > 1
        by_kind = len({_kind(t) for t in same_subject if _marks(t) == _marks(text)}) > 1

        def names(row, text=text, target=target, by_marks=by_marks, by_kind=by_kind) -> bool:
            requirement = row["requirement"]
            if not _roots(requirement) & target or by_kind and _kind(requirement) != _kind(text):
                return False
            wanted, given = _marks(text), _marks(requirement) or _marks(row.get("source_excerpt"))
            return given == wanted if by_marks else not (wanted and given) or bool(wanted & given)

        tests.append(names)
    return tests


def _targets(items: list[tuple[str, str]]) -> list[set[str]]:
    """For each item, the words that tell it from the others: "invoice reconciliation" beside "invoice processing" is told by its second word."""
    roots = [_roots(text) for text, _ in items]
    out = []
    for i, own in enumerate(roots):
        others = set().union(*(r for j, r in enumerate(roots) if j != i and r != own)) if len(roots) > 1 else set()
        out.append(own - others or own)
    return out


def _profile_lines(profile_text: str) -> list[tuple[str, str, str]]:
    """(kind, plain text, text) for each line of the profile the writer was given: "title" is a role's heading line, "study" an education or
    certification line, "line" everything else."""
    out, section = [], ""
    for raw in str(profile_text or "").splitlines():
        line = raw.strip()
        if re.match(r"^[A-Z][A-Z &()/\-]+(?:\s*\([^)]*\))?:$", line):
            section = line
            continue
        if not line or line == "(none recorded yet)":
            continue
        kind = "line"
        if section.startswith("EXPERIENCE") and raw.startswith("- "):
            kind = "title"
        elif section.startswith(("EDUCATION", "CERTIFICATIONS")):
            kind = "study"
        out.append((kind, _plain(line), " ".join(line.split())))
    return out


def _positive_clauses(texts: list[str], blocks, components: list[str]) -> list[list[str]]:
    """The clauses of the member's words that may show something. Where what is named was denied, or listed after a denial ("never used Python
    and SQL"), only a clause that names it without "not" or "never" counts."""
    kept, dropped = [], []
    for text in texts:
        ok, out = jf.clear_clauses(text, blocks)
        kept, dropped = kept + ok, dropped + out

    def names(words: list[str]) -> bool:
        return any(jf._covers({jf._root(w) for w in words}, c) for c in components)

    if any(names(words) for words in dropped):
        kept = [words for words in kept if names(words) and not set(words) & jf._VERBAL_NEGATION]
    return kept


def _says(requirement: str, text: str, light, own_title: bool) -> str:
    """"met", "partial" or "missing", from the words of one text. `light` says which clauses only watched or studied."""
    need = jf._words(jf._norm(requirement))
    components = jf._components(requirement)

    def blocks(words: list[str]) -> bool:  # a heading line is the member's own role, whatever job noun it holds
        return bool(jf._denied(words, components) or not own_title and jf._about_someone_else(words) or light(words)
                    or set(words) & (_FUTURE | jf._NOT_CURRENT))

    own = _positive_clauses([text], blocks, components)
    if not own:
        return "missing"
    year = jf._expiry_for(_ordered(text), components)[0] if need & jf._CREDENTIAL_WORDS else None
    if year is not None and year < datetime.date.today().year:
        return "missing"
    if not need & jf._ASSIST_WORDS and jf.only_helped(own):
        return "partial"
    return "met"


def _sentence_level(requirement: str, quote: str, sentence: str, own_title: bool) -> str:
    """The lower of what the quoted words say and what the sentence around them adds: a denial, watching, studying, helping, an expiry, or a
    title that serves the person it names ("Assistant to the Office Manager" is not office manager experience)."""
    served = own_title and _SERVES_ANOTHER.search(sentence)
    if served and _roots(requirement) <= _roots(sentence[served.end():]):
        return "missing"
    learning_named = bool(jf._words(jf._norm(requirement)) & _LEARNING)
    quoted = _says(requirement, quote, lambda words: jf._light(words, learning_named), own_title)
    around = _says(requirement, sentence, lambda words: not learning_named and bool(set(words) & _WATCHED), own_title)
    # a course or study named before the quoted words governs them ("completed a course in ..."), unless they open with a thing done
    before = f" {_plain(sentence)} ".split(f" {_plain(quote)} ")[0]
    studied = set(before.split()) & _STUDY_CONTEXT or re.search(r"\btraining (?:in|on)\b", before)
    if studied and not learning_named and not jf._past_action(_plain(quote).split()[0]):
        around = "missing"
    return min(quoted, around, key=("missing", "partial", "met").index)


def _asks_credential(requirement) -> bool:
    """Whether every way of meeting the requirement is a certificate or licence: "CPR or first aid certification", not "forklift experience or
    certification", "software license management" or "managing software licenses"."""
    def asked(side: str) -> bool:
        if _ABOUT_CREDENTIALS.search(side):
            return False
        words = jf._WORD.findall(side.lower().replace("\u2019", "").replace("'", ""))
        return bool(words) and (words[-1] in jf._CREDENTIAL_WORDS or bool(_CREDENTIAL_ASKED.search(side)))

    return all(asked(side) for side in jf._sides(str(requirement or "")))


def _not_yet_held(sentence: str, quote: str) -> bool:
    """Whether the certificate or licence quoted is one still being worked for: "Studying for CPR certification", "CPR certification
    (pending)". The part of the sentence the quote comes from is read; a part that only says so ("..., expected May 2027") speaks of the one
    before it. A renewal still to come does not unmake a certificate."""
    parts = [_plain(part) for part in _HELD_PARTS.split(sentence)]
    named = [bool(jf._words(part) & jf._CREDENTIAL_WORDS) for part in parts]
    plain = _plain(quote)
    about = [i for i, part in enumerate(parts) if f" {plain} " in f" {part} "] or [i for i, credential in enumerate(named) if credential]

    def waiting(i: int) -> bool:
        if (_NOT_YET_HELD if named[i] else _ALSO_WAITED_FOR).search(parts[i]) and not _RENEWAL.search(parts[i]):
            return True
        return i + 1 < len(parts) and not named[i + 1] and bool(_STATUS_ONLY.match(parts[i + 1]))

    return bool(about) and all(waiting(i) for i in about)


def _possession(words: list[str]) -> int | None:
    """Where a clause's own verb is having or keeping something ("Holds ...", "I currently hold ..."), or None."""
    at = next((i for i, w in enumerate(words) if w not in {"i", "we", "also"} and not w.endswith("ly")), None)
    return at if at is not None and words[at] in _HELD_AS_MINE else None


def _names_credential(sentence: str) -> bool:
    """Whether a sentence of the profile names a certificate or licence the member holds, not only the work: "Holds a CPR certification",
    "CPR certification", "CPR certified". When it ran out is _says' question, not this one."""
    for words, _ in jf._segments(sentence):
        if set(words) & (jf._APPLICATION_WORDS | jf._NOT_CURRENT):
            continue
        duty = words[0] in jf._ACTION_VERBS | jf._ASSIST_WORDS | {"i", "we"}
        verb = _possession(words)
        for j, word in enumerate(words):
            if word not in jf._CREDENTIAL_WORDS | _NAMED_BY_LETTERS or jf._in_denial_scope(words, j):
                continue
            before = set(words[max(0, j - 4): j])
            if words[j + 1: j + 2] and words[j + 1] in _PAPERWORK or duty and before & _SOMEONE_ELSES:
                continue  # "certification records", "staff certification": work on certificates, not holding one
            # "Holds an American Red Cross CPR certification": the verb may be far off, with only the certificate's name between
            theirs = verb is not None and verb < j and not set(words[verb + 1: j]) & _NOT_ITS_NAME and not set(words[j + 1:]) & _SOMEONE_ELSES
            # a line that only lists it names it; a line about a duty has to say it is theirs ("Trained staff for forklift certification")
            if not duty or word in jf._SELF_CREDENTIAL or before & _HELD_AS_MINE or theirs:
                return True
    return False


def evidence_level(requirement: str, quote: str, lines: list[tuple[str, str, str]], credential: bool = False) -> str:
    """"met", "partial" or "missing": the most a quote from the profile can show for this requirement. It is never raised above what the
    writer proposed; whether the words mean the requirement is the writer's judgement. The quoted words are judged inside the sentence they
    come from: "used Python" out of "Never used Python." shows nothing. Where a certificate or licence is asked for (by the row's words, or
    `credential` from the posting's), a line outside education and certifications has to name one."""
    credential = credential or _asks_credential(requirement)
    plain = _plain(quote)
    found = [(kind, text) for kind, plain_line, text in lines if plain and f" {plain} " in f" {plain_line} "]
    if not found:
        return "missing"  # no line of the profile holds these words (words from the posting are not the member's evidence)
    need = jf._words(jf._norm(requirement))
    kinds = {kind for kind, _ in found}
    if kinds == {"study"} and not need & _LEARNING:
        return "missing"  # a course or degree is not work done
    if kinds == {"title"} and not ({"year", "years"} & need or _roots(requirement) <= _roots(quote)):
        return "missing"  # a job title alone shows no particular duty or credential
    levels = []
    for kind, line in found:
        sentences = [part for part in re.split(r"(?<=[.!?;])\s+", line) if f" {plain} " in f" {_plain(part)} "]
        # a quote that runs over two sentences is judged with its whole line
        for part in sentences or [line]:
            if credential and (_not_yet_held(part, quote) or kind != "study" and not _names_credential(part)):
                levels.append("missing")  # doing the work, or working towards it, is not holding the certificate
            else:
                levels.append(_sentence_level(requirement, quote, part, kind == "title"))
    return max(levels, key=("missing", "partial", "met").index)


def _better(a: str, b: str) -> str:
    return max(a, b, key=("missing", "partial", "met").index)


def _lower(a: str, b: str) -> str:
    return min(a, b, key=("missing", "partial", "met").index)


def _rows(report: dict) -> list[dict]:
    out = []
    for key, fixed in (("requirements_met", "met"), ("required_qualification_gaps", None)):
        for row in report.get(key) or []:
            if isinstance(row, dict) and str(row.get("requirement", "")).strip():
                status = fixed or ("partial" if row.get("status") == "partial" else "missing")
                importance = "required" if row.get("importance") == "required" else "preferred"
                out.append({**row, "importance": importance, "disposition": status, "proposed": status})
    return out


def check(report, posting: str, profile_text: str):
    """(the checked report, requirement names the interview should also ask about). The report keeps its shape; report["inventory"] says
    whether a grade may rest on it ("complete"), what was wrong ("problems") and whether any row was changed ("corrected")."""
    if not isinstance(report, dict) or "requirements_met" not in report:
        return report, []
    rows, problems, corrected = _rows(report), [], False
    posted, posted_roots, lines = f" {_plain(posting)} ", _roots(posting), _profile_lines(profile_text)
    items = posting_items(posting)
    names_item = _named_by(items)
    posted_marks = _marks(posting)

    for row in rows:
        excerpt = _plain(row.get("source_excerpt"))
        words = _roots(row["requirement"])
        if not (excerpt and f" {excerpt} " in posted) and not (words and words <= posted_roots) or not _marks(row["requirement"]) <= posted_marks:
            problems.append("source")  # neither a quote nor the requirement's own words are in the posting, or a figure that is not
        if row["disposition"] != "missing":
            named = [text for (text, _), names in zip(items, names_item) if names(row)]
            # "CPR" listed for "CPR certification" still asks for the certificate
            credential = bool(named) and all(_asks_credential(text) and words <= _roots(text) for text in named)
            shown = _lower(row["disposition"], evidence_level(row["requirement"], str(row.get("evidence") or ""), lines, credential))
            corrected = corrected or shown != row["disposition"]
            row["disposition"] = shown

    for row in rows:
        named = {kind for (_, kind), names in zip(items, names_item) if names(row)}
        if len(named) == 1 and row["importance"] not in named:
            row["importance"], corrected = named.pop(), True

    for text, _ in items:
        # "Python or SQL" offers a choice: rows that name one side each are one requirement
        sides = [_roots(s) for s in re.split(r"\s+or\s+", text)]
        if len(sides) != 2 or not all(1 <= len(s) <= 3 for s in sides):
            continue
        wanted = _marks(text)
        found = [next((r for r in rows if _roots(r["requirement"]) == side
                       and not (wanted and _marks(r["requirement"]) and not wanted & _marks(r["requirement"]))), None) for side in sides]
        if all(found) and found[0] is not found[1]:
            keep, drop = sorted(found, key=rows.index)
            keep["requirement"], keep["disposition"] = text, _better(keep["disposition"], drop["disposition"])
            keep["proposed"] = _better(keep["proposed"], drop["proposed"])
            rows.remove(drop)
            corrected = True

    seen: list[dict] = []
    answers = {id(row): {i for i, names in enumerate(names_item) if names(row)} for row in rows}  # the posting lines each row answers
    for row in list(rows):
        first = next((earlier for earlier in seen if _same_requirement(earlier, row, answers[id(earlier)], answers[id(row)])), None)
        if first is None:
            seen.append(row)
            continue
        if first["proposed"] != row["proposed"] or first["importance"] != row["importance"]:
            problems.append("conflict")  # one requirement, two results: keep the lower and grade nothing
            first["disposition"] = _lower(first["disposition"], row["disposition"])
        rows.remove(row)
        corrected = True

    added = []
    for (text, kind), names in zip(items, names_item):
        if not any(names(row) for row in rows):
            problems.append("omitted")
            text = text[:1].upper() + text[1:]
            rows.append({"requirement": text, "importance": kind, "source_excerpt": text, "disposition": "missing", "proposed": "absent"})
            added.append(text)

    met, gaps, lost = [], [], []
    for row in rows:
        disposition, proposed = row.pop("disposition"), row.pop("proposed")
        if disposition == "met":
            met.append({k: v for k, v in row.items() if k not in ("status", "explanation", "how_to_close")})
            continue
        row["status"] = disposition
        if disposition != proposed:  # moved here, or lowered, by this check: the writer's explanation no longer fits
            row["explanation"] = NOT_YET
            if proposed == "met":
                row.pop("how_to_close", None)
                added.append(row["requirement"])
                lost.append(_roots(row["requirement"]))
        gaps.append(row)

    out = {**report, "requirements_met": met, "required_qualification_gaps": gaps,
           "inventory": {"complete": not problems, "problems": sorted(set(problems)), "corrected": corrected}}
    if lost and isinstance(report.get("strengths"), list):  # a strength that only repeats a requirement the profile does not show is not one
        out["strengths"] = [s for s in report["strengths"] if not any(roots and roots <= _roots(s) for roots in lost)]
    return out, list(dict.fromkeys(added))


def match_the_grade(report, fit: dict | None) -> None:
    """The match level and the sentence under it come from the same checked lists as the grade. The writer's sentence is kept only when its
    level agrees and no row was changed; otherwise the grade's own approved verdict takes its place. Lists that failed the check get no level
    either."""
    inventory = report.get("inventory") if isinstance(report, dict) else None
    if not isinstance(inventory, dict):
        return
    if not inventory["complete"]:
        report["match_level"], report["match_rationale"] = NOT_GRADED_LEVEL, NOT_GRADED
    elif fit:
        level = LEVEL_FOR_GRADE[fit["letter"]]
        if report.get("match_level") != level or inventory["corrected"]:
            report["match_rationale"] = fit["verdict"]
        report["match_level"] = level


def _stem(word: str) -> str:
    return _SAME_AS.get(jf._root(word), jf._root(word))


def _figures(text) -> set[str]:
    return {_FIGURES.get(w, w) for w in _plain(text).split() if w.isdigit() or w in _FIGURES}


def _states_an_action(words: list[str]) -> bool:
    """Whether a clause of an answer says what the member did, as "I filed them" or "filing invoices" does and "every Friday" does not."""
    for i, word in enumerate(words):
        if word in ("i", "we"):
            after = next((w for w in words[i + 1:] if not w.endswith("ly")), "")
            if after and after not in _EMPTY_VERBS:
                return True
        elif (word in jf._ACTION_VERBS | jf._ASSIST_WORDS | jf._LIGHT_WORDS | jf._IRREGULAR_PAST
              or len(word) > 4 and word.endswith(("ed", "ing")) and word not in _ING_NOUNS):
            return True
    return False


def _actions(statement: str) -> set[str]:
    """The stems of what a drafted sentence says the member did: its first verb, and the verb of each part joined to it."""
    out = set()
    for number, (words, _) in enumerate(jf._segments(statement)):
        word = next((w for w in words if w not in _LEADS_IN and not w.endswith("ly")), "")
        if word and (number == 0 or jf._past_action(word) or word in jf._ACTION_VERBS | jf._ASSIST_WORDS):
            out.add(_stem(word))
    return out


def _answers_state(statement: str, clauses: list[list[str]], affirmed: list[str]) -> bool:
    """Whether the member's own words (the clauses of their answers that may show something) support the drafted sentence. What it says they
    did must be their verb or an equivalent one; only where the answers add detail and no action of their own does the question they said yes
    to supply it. A figure or a day must be theirs, and so must every other word, or the affirmed question's: only joining words may be new."""
    answered = " ".join(word for words in clauses for word in words)
    theirs = {_stem(w) for words in clauses for w in words}
    if not any(_states_an_action(words) for words in clauses):
        theirs |= {_stem(w) for w in _ordered(" ".join(affirmed))}
    if not _actions(statement) <= theirs or not _figures(statement) <= _figures(" ".join([answered, *affirmed])):
        return False
    said = {_stem(w) for w in [*answered.split(), *_ordered(" ".join(affirmed))]}
    return all(w in _JOINS or w in _FIGURES or w.isdigit() or _stem(w) in said for w in _ordered(statement))


def interview_facts(facts, history) -> list:
    """The drafted facts that the member's own answers support. Each must name the questions it came from; none of them may be a "no" or a
    skip, one must be answered in the member's words, and those words must state what the sentence says (_answers_state) and not deny it.
    Where the answer says they helped or watched and the sentence does not, the fact is marked so that it earns no more than that."""
    answers = {h.get("id"): h for h in history or [] if isinstance(h, dict) and isinstance(h.get("id"), str)}
    kept = []
    for fact in facts or []:
        if not isinstance(fact, dict):
            continue
        ids = fact.get("source_question_ids")
        cited = [answers.get(i) for i in ids if isinstance(i, str)] if isinstance(ids, list) else []
        if not cited or not all(cited):
            continue
        cited += [answers[c["follow_up_to"]] for c in cited if isinstance(c.get("follow_up_to"), str) and c["follow_up_to"] in answers]
        if any(c.get("type") != "detail" and str(c.get("answer", "")).strip().lower() in ("no", "skip") for c in cited):
            continue
        said = [str(c.get("answer", "")) for c in cited if c.get("type") == "detail" and _plain(c.get("answer")) not in _NO_ANSWER]
        if not said:
            continue  # a bare "yes" states nothing
        statement = str(fact.get("bullet_text", ""))
        affirmed = [str(c.get("question", "")) for c in cited
                    if c.get("type") != "detail" and str(c.get("answer", "")).strip().lower() == "yes"]
        components = jf._components(statement)
        own = _positive_clauses(said, lambda w: jf._denied(w, components) or jf._about_someone_else(w) or set(w) & _FUTURE, components)
        if not own or not _answers_state(statement, own, affirmed):
            continue
        doing = [words for words in own if not jf._light(words, False)]
        if not doing and not jf._light(_ordered(statement), False):
            continue  # they watched or studied it; the sentence says they did it
        if doing and jf.only_helped(doing) and not jf.only_helped([_ordered(statement)]):
            fact = {**fact, "limited_to": fact.get("bullet_text")}
        kept.append(fact)
    return kept
