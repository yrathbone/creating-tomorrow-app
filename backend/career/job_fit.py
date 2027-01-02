"""Job Fit score: "does this JOB match YOU", computed in plain code from the
comparison's requirement lists (not an AI opinion).

Inputs are the match_report's `requirements_met` and `required_qualification_gaps`
(each with an importance), so the denominator is the whole posting. Required
requirements weigh more than preferred ones. A "partial" gap earns half credit,
a gap the candidate confirmed in the interview counts as met (half where what they
said is that they helped), and a missing one earns nothing. A comparison whose
requirement lists failed the check in career/requirement_inventory.py has no fit.

The result is deliberately a letter and a band, never a 0-100 number to chase:
a strong honest fit is the goal, not a perfect score. It is separate from the
resume's Keyword Match grade (does the RESUME reflect the posting).
"""
import datetime
import re

WEIGHT = {"required": 3, "preferred": 2}
CREDIT = {"partial": 0.5, "missing": 0.0}

# (minimum percent, letter, band label, title, verdict)
BANDS = [
    (90, "A", "90%+", "Strong fit", "Strong fit. This job lines up with what you have already done. Apply."),
    (80, "B", "80–89%", "Good fit", "Good fit. Apply, and be ready to speak to the gaps below."),
    (70, "C", "70–79%", "Stretch", "A stretch. Apply if you can speak to the required gaps below."),
    (0, "D", "under 70%", "Not yet a fit", "Not a strong fit yet. Look at what would close the gaps below before spending time on this one."),
]

_PAREN = re.compile(r"\([^)]{0,300}\)")  # bounded, so a pile of unclosed brackets cannot make matching slow
# (#622) "+" and "#" stay with their letters, so "C++" and "C#" are words of their own, not "C".
_WORD = re.compile(r"[a-z0-9]+(?:\+\+|#)?")


_RD = re.compile(r"\br\s*&\s*d\b")  # "R&D" is research and development, not the language R


def _norm(text: str) -> str:
    return " ".join(_WORD.findall(_RD.sub("rnd", _PAREN.sub(" ", (text or "").lower()))))


# (#621) A confirmed fact closes a gap only when its own statement is a positive, verified claim about that gap. The category match alone
# is not evidence: a denial, an observation or a course, or a statement about something else filed under the same category, leaves the
# gap open. Silence is never read as a denial, and the grade formula does not change.
#
# (#622) The statement is read clause by clause. A denial reaches its own clause: "without", "no" and "lack" reach the words after them
# ("without errors" denies errors, not catalog software), while "not", "never" and "dont" deny the whole clause ("catalog software was not
# used" denies catalog software). A clause counts as evidence when it is the candidate's own positive claim: not a denial, not about someone
# else, and not only an observation, an interest, a pending plan or an introductory course, unless the requirement itself names learning.
# The clauses that count must show every required component of the requirement (its content words, matched by light morphology and a small
# synonym set), and a credential requirement also needs the credential named in a counting clause. "Holds a forklift certification" closes
# a forklift certification; "operated a forklift" does not.
_DENIAL_WORDS = {"no", "not", "never", "none", "nothing", "without", "lack", "lacks", "lacking", "unable", "cannot", "cant", "unfamiliar",
                 "dont", "doesnt", "didnt", "havent", "hasnt", "hadnt", "wont", "isnt", "arent", "wasnt", "werent"}
# A verbal negation denies what the clause says about the requirement, whichever side of the negation it falls on.
_VERBAL_NEGATION = {"not", "never", "cannot", "cant", "dont", "doesnt", "didnt", "havent", "hasnt", "hadnt", "wont", "isnt", "arent", "wasnt",
                    "werent"}
_LIGHT_WORDS = {"observed", "observing", "observation", "shadowed", "shadowing", "watched", "watching", "introductory", "intro", "coursework",
                "course", "courses", "class", "classes", "training", "trained", "studied", "studying", "discussed", "discussing", "overview",
                "exposure", "familiar", "familiarity", "interested", "interest", "interests", "eager", "keen", "curious", "aspiring", "hoping",
                "want", "wants", "wanted", "learning", "learn", "pending", "upcoming", "progress", "intend", "intends", "intending"}
_LEARNING_WORDS = {"course", "courses", "coursework", "class", "classes", "training", "trained", "education"}
_CREDENTIAL_WORDS = {"certification", "certifications", "certified", "certificate", "certificates", "certify", "license", "licenses", "licensed",
                     "licence", "licensure", "permit", "credential", "credentials", "accredited"}
# "Trained colleagues ..." (or taught, led, ran ... with a people word close by) is the candidate delivering training to others, not attending it.
_DELIVERY_VERBS = {"trained", "taught", "coached", "led", "lead", "leads", "ran", "run", "delivered", "facilitated", "mentored"}
_DELIVERY_LIGHT = {"trained", "training"}
_PEOPLE = {"colleague", "colleagues", "coworker", "coworkers", "staff", "team", "teammates", "peers", "peer", "employee", "employees",
           "student", "students", "trainee", "trainees", "volunteer", "volunteers", "intern", "interns", "hire", "hires", "member", "members",
           "client", "clients", "customer", "customers", "user", "users", "people", "new"}
# A clause about someone else ("while another team processed payments") is not the candidate's evidence.
_THIRD_PARTY = {"another", "someone", "somebody", "they", "their", "them"}
_FIRST_PERSON = {"i", "my", "me", "we", "our", "us"}
# (#623) "and" and "or" join the objects of one clause ("Never used Python and SQL"), so a denial, an observation or an interest reaches them.
# Only punctuation and a contrast word end a clause.
_CLAUSE_BREAK = re.compile(r"[,;.!?()]|\b(?:but|while|whereas|although|though|however|yet|except|because|so)\b")
_CONJUNCT = re.compile(r"\b(?:and|or)\b")
_LANGUAGE_LETTERS = {"c", "r"}  # one-letter language subjects that are real requirements
_JOB_STOP = {"a", "an", "and", "or", "of", "the", "for", "with", "in", "on", "at", "to", "by", "from", "as", "is", "are", "be", "have", "has",
             "experience", "experienced", "skill", "skills", "proficiency", "proficient", "knowledge", "ability", "abilities", "familiarity",
             "understanding", "working", "work", "years", "year", "use", "using", "used", "strong", "good", "basic", "level", "practical",
             "hands", "hand", "real", "certification", "certified", "certificate", "license", "licensed", "required", "preferred", "this",
             "that", "it", "you", "your", "i", "my", "on"}
# (#622) Words that name the setting of a requirement rather than its subject. A fact must show the other components.
_GENERIC_WORDS = {"compliance", "management", "operations", "reporting", "support", "services", "service", "systems", "system", "tools", "tool"}

# (#623) A supervisor or manager's action or credential is not the candidate's ("supervisor holds a forklift certification"). Colleagues are
# not listed: "Trained colleagues ..." is the candidate delivering training, which _delivers_training handles.
_THIRD_PARTY_NOUNS = {"supervisor", "supervisors", "manager", "managers", "boss", "director", "directors", "instructor", "instructors"}
_BE_WORDS = {"was", "were", "be", "been", "being", "is", "are", "am", "got", "get", "gets"}
# A word that shows the candidate holds a credential, when it comes within four words before the credential word.
_HOLD_WORDS = {"hold", "holds", "held", "holding", "have", "has", "had", "earned", "obtained", "completed", "passed", "possess", "possesses",
               "maintain", "maintains", "current", "valid", "active"}
# An adjective that is itself the claim: "Certified forklift operator" holds the certification.
_SELF_CREDENTIAL = {"certified", "licensed", "licence", "accredited"}
# (#623) A credential that is no longer current does not close the gap: "own expired forklift certification". (#624) "Expires next year"
# describes a credential that is valid now, so only a state that has ended counts here. A year before this year is handled separately.
_NOT_CURRENT = {"expired", "lapsed", "revoked", "suspended", "inactive", "ended", "obsolete"}
# (#624) Paperwork about a credential is not the credential: "Completed the forklift certification application".
_APPLICATION_WORDS = {"application", "applications", "apply", "applying", "applied", "applicant", "paperwork", "enroll", "enrolled",
                      "enrolling", "enrollment", "registration", "registering", "pending", "request", "requested", "requesting", "attempt",
                      "attempted", "attempting"}
# (#624) What the candidate will or hopes to do is not a claim they hold now: "I will complete Python programming next year".
_FUTURE_WORDS = {"will", "intend", "intends", "intending", "hope", "hopes", "hoping", "aim", "aims", "aiming", "want", "wants", "wanted",
                 "going", "expect", "expects", "expecting", "soon", "upcoming", "eventually", "aspiring"}
# (#624) A present-tense or current word says the credential is held now, so a year in the same clause does not make it historical.
_PRESENT_HOLDING = {"current", "currently", "now", "present", "valid", "active", "holds", "hold", "holding", "has", "maintains", "maintain",
                    "possesses", "possess"}
_EXPIRY_WORDS = {"expire", "expires", "expiring", "expiry", "expiration"}
# (#626) Words that may sit between a credential and the expiry word that dates it ("certification in 2025, expiring", "that expires",
# "with expiry"). Another noun in that place ("followed by separate CPR expiry 2028") means the expiry dates a different credential.
_EXPIRY_LINKS = {"in", "on", "until", "through", "till", "to", "is", "was", "that", "which", "it", "valid", "date", "dated", "of", "with",
                 "this", "its"}
# (#627) Articles are passed over as well: "with an expiration date of 2028". "valid through", "valid until" and "valid till" state an expiry.
_ARTICLES = {"a", "an", "the"}
_VALID_TO = {"through", "until", "till"}
# (#629) An expiry phrase, by its first word. "valid to" and "good through" also state an expiry, when a year follows: "valid to work" has no year.
_EXPIRY_PHRASE = {"valid": {"through", "until", "till", "to"}, "good": {"through", "until", "till"}}
# (#629) "of", "in" and "on" between two words of a credential name belong to that name: "operation of forklifts certification".
_NAME_BRIDGES = {"of", "in", "on"}
# (#624) The subject of a clause, when one is written, decides whose claim it is. A first-person subject makes it the candidate's; a third-party
# subject makes it someone else's. A role noun after the verb ("Holds a forklift certification as a warehouse supervisor") does not.
_FIRST_PERSON_SUBJECT = {"i", "we", "me", "us"}
_OTHER_PEOPLE_SUBJECT = _THIRD_PARTY | _THIRD_PARTY_NOUNS | {"colleague", "colleagues", "coworker", "coworkers", "teammate", "teammates",
                                                              "peer", "peers"}
# (#623) A clause that restates the requirement is not the candidate's evidence: "merely saying Python programming is required".
_MENTION_WORDS = {"required", "require", "requires", "requirement", "requirements", "needed", "needs", "must", "should", "preferred", "merely",
                  "mention", "mentioned", "listed", "saying", "says", "say"}
# Words that begin the candidate's own predicate. A coordinated clause that starts with one of them ("... and wrote scripts") is a new claim,
# so it does not inherit the denial, observation or interest of the clause before it.
_ACTION_VERBS = {"used", "use", "uses", "using", "operated", "operate", "processed", "process", "performed", "perform", "completed", "complete",
                 "led", "lead", "ran", "run", "managed", "manage", "trained", "taught", "coached", "delivered", "analyzed", "analysed", "audited",
                 "supervised", "reviewed", "resolved", "handled", "supported", "tested", "implemented", "prepared", "created", "served", "worked",
                 "oversaw", "configured", "administered", "earned", "obtained", "held", "holds", "wrote", "written", "developed", "built",
                 "designed", "coded", "programmed", "maintained", "authored", "produced", "write", "build", "develop", "design"}
_PREDICATE_STARTS = _ACTION_VERBS | _FIRST_PERSON | _THIRD_PARTY | _THIRD_PARTY_NOUNS | _DENIAL_WORDS | _BE_WORDS | {"has", "have", "had"}
# (#734) Helping with a thing shows part of it. "Helped suppliers by reconciling their invoices" is the work itself, with who it helped.
_ASSIST_WORDS = {"assist", "assists", "assisted", "assisting", "help", "helps", "helped", "helping", "aided", "aiding"}
_IRREGULAR_PAST = {"built", "drove", "held", "kept", "led", "made", "ran", "sold", "took", "taught", "wrote", "oversaw"}
# (#624) The first verb-like word that ends a clause's subject. A clause that opens with one has no written subject.
_SUBJECT_STOP = (_ACTION_VERBS | _ASSIST_WORDS | _BE_WORDS | _DENIAL_WORDS
                 | {"has", "have", "had", "hold", "holding", "possess", "possesses", "passed"})


def _words(text: str) -> set[str]:
    """Lower-case words, with apostrophes removed so "don't" reads as "dont"."""
    return set(_WORD.findall((text or "").replace("\u2019", "").replace("'", "").lower()))


def _root(word: str) -> str:
    """(#622) A light stem with justified morphology only: plural -s and -es, -ed and -ing, and a final e. "auditing" and "audited" meet at
    "audit", and "programming" meets "program". A shared prefix is not evidence: "payroll" and "payments" do not meet, and neither do
    "PostGIS" and "PostgreSQL"."""
    if len(word) > 3 and word.endswith("ies"):
        return word[:-3] + "y"
    for suffix in ("ing", "ed", "es", "s"):
        if word.endswith(suffix) and len(word) - len(suffix) >= 4 and not word.endswith("ss"):
            stem = word[: -len(suffix)]
            if suffix in ("ing", "ed") and len(stem) > 4 and stem[-1] == stem[-2] and stem[-1] not in "aeiouslz":
                stem = stem[:-1]  # "programming" -> "programm" -> "program"
            word = stem
            break
    if word.endswith("e") and len(word) > 4:
        word = word[:-1]
    return word


_GENERIC_ROOTS = {_root(w) for w in _GENERIC_WORDS}
# (#622) Evidence that shows a component in other words: "Completed Python scripts" shows Python programming.
_SYNONYMS = {_root("programming"): {_root(w) for w in ("script", "scripts", "scripting", "code", "coding")}}
# (#734) The same accounting work in other words ("balanced billing statements against payments" is invoice reconciliation), and noun forms the
# light stemmer does not meet ("reconciliation" and "reconciled"). A short, reviewable list: anything not on it still needs the same words.
for _group in (("reconciliation", "reconcile", "reconciled", "reconciling", "balanced", "balancing", "matched", "matching"),
               ("invoice", "invoices", "billing", "bill")):
    for _word in _group[:2]:
        _SYNONYMS.setdefault(_root(_word), set()).update(_root(w) for w in _group if _root(w) != _root(_word))
# (#623) An application or app is programming only when the candidate built it: "Developed Python applications" shows Python programming,
# "Used Python for online applications" does not.
_PROGRAM_ROOT = _root("programming")
_BUILT_PROGRAM_NOUNS = {_root(w) for w in ("application", "applications", "app", "apps")}
_BUILD_VERBS = {_root(w) for w in ("developed", "develop", "built", "build", "created", "create", "wrote", "write", "designed", "design",
                                   "coded", "programmed", "engineered", "maintained", "maintain")}


def _covers(roots: set[str], component: str) -> bool:
    return component in roots or bool(roots & _SYNONYMS.get(component, set()))


def _components(text: str) -> list[str]:
    """(#622) The content roots a requirement names, in order. Glue, filler, credential words and one-letter tokens (other than the
    language letters C and R) are not components."""
    roots: list[str] = []
    for word in _norm(text).split():
        if word in _JOB_STOP or word in _CREDENTIAL_WORDS or (len(word) == 1 and word not in _LANGUAGE_LETTERS):
            continue
        root = _root(word)
        if root not in roots:
            roots.append(root)
    return roots


# (#625) "next year's sales" dates the object of a clause, not the action ("Used Python to forecast next year's sales" is a completed use).
# The possessive is read before apostrophes are removed, and the whole phrase becomes one neutral word.
_DATED_OBJECT = re.compile(r"\bnext\s+years?'s\b")


def _segments(statement: str) -> list[tuple[list[str], str]]:
    """(#622, #623, #625) The words of each clause, with what joined it to the clause before it: "and" or "or", "," after a comma (#734), or ""
    when a sentence or a contrast starts it. "and SQL" in "Never used Python and SQL" is a coordinated object. A clause ends at punctuation or
    at a contrast word; "and" and "or" only join objects."""
    text = _DATED_OBJECT.sub(" nextobject ", (statement or "").replace("\u2019", "'").lower())
    text = _RD.sub("rnd", text.replace("'", ""))
    out: list[tuple[list[str], str]] = []

    def add(words: list[str], joiner: str) -> None:
        if not words:
            return
        # (#629) "Holds forklift certification, expired 2025" is the same kind of clause: a not-current word that opens it states the credential
        # before it is not current, so the credential does not close the gap.
        if (words[0] in _EXPIRY_WORDS or _valid_to_start(words) or words[0] in _NOT_CURRENT) and out:
            # (#625) "Earned ... in 2025, expiring 2028": a clause that opens with an expiry word says when the credential before it expires.
            # (#627) "Holds forklift certification, valid through 2025" is the same kind of clause.
            out[-1] = (out[-1][0] + words, out[-1][1])
        else:
            out.append((words, joiner))

    comma = False
    for number, part in enumerate(re.split(f"({_CLAUSE_BREAK.pattern})", text)):
        if number % 2:  # the break itself
            comma = part == ","
            continue
        joiner = "," if comma else ""
        last = 0
        for match in _CONJUNCT.finditer(part):
            add(_WORD.findall(part[last:match.start()]), joiner)
            joiner = match.group(0)
            last = match.end()
        add(_WORD.findall(part[last:]), joiner)
    return out


def _alternative_clauses(segments: list[tuple[list[str], str]]) -> set[int]:
    """(#626) The indexes of every clause in a part that contains an "or". A part is a run of clauses joined by "and" or "or", starting at a
    clause that is not joined to the one before it. "Used either Python or SQL" is one such part: the "or" makes both items alternatives,
    and an alternative shows neither item, so no clause of that part can close a gap."""
    out: set[int] = set()
    start = 0
    for index in range(1, len(segments) + 1):
        if index == len(segments) or segments[index][1] in ("", ","):
            if any(joiner == "or" for _, joiner in segments[start:index]):
                out.update(range(start, index))
            start = index
    return out


def _denied(words: list[str], components: list[str]) -> bool:
    """(#622) A denial word denies the requirement only when a component of the requirement is in its scope: the words after it in
    the same clause, or for a verbal negation ("was not used") the whole clause."""
    for i, word in enumerate(words):
        if word not in _DENIAL_WORDS:
            continue
        scope = words if word in _VERBAL_NEGATION else words[i + 1:]
        if any(_covers({_root(w) for w in scope}, c) for c in components):
            return True
    return False


def _delivers_training(words: list[str]) -> bool:
    """(#622) "Trained colleagues ..." is the candidate teaching others. The same verb with no people word is not. (#623) A passive form
    ("was trained by colleagues") is training the candidate received, so it is not a delivery."""
    for i, word in enumerate(words):
        if word not in _DELIVERY_VERBS or not (set(words[i + 1: i + 4]) & _PEOPLE):
            continue
        # (#627) "Trained with colleagues in Python programming" puts the candidate among the trainees. "with" right after the verb is companion
        # language, so it is not delivery and does not earn credit for teaching.
        # (#629) "Trained alongside colleagues" is companion language too.
        if words[i + 1: i + 2] in (["with"], ["alongside"]):
            continue
        passive = (i > 0 and words[i - 1] in _BE_WORDS) or words[i + 1: i + 2] == ["by"]
        if not passive:
            return True
    return False


def _received_from_people(words: list[str]) -> bool:
    """(#624) A delivery verb in passive form, with other people close by, is training the candidate received: "Was taught Python programming by
    colleagues", "Was led by my manager". The same verb with the candidate as the actor is delivery, which _delivers_training handles."""
    people = _PEOPLE | _THIRD_PARTY | _THIRD_PARTY_NOUNS
    for i, word in enumerate(words):
        if word not in _DELIVERY_VERBS:
            continue
        rest = words[i + 1:]
        be_before = i > 0 and words[i - 1] in _BE_WORDS
        if "by" in rest:
            # The agent follows "by", possibly after the object: "taught Python programming by colleagues".
            after_by = rest[rest.index("by") + 1:]
            # (#625) In the active form with people as the object, "Trained colleagues ... by pairing with new employees", a "by" phrase that
            # opens with a gerund gives the means of the candidate's own delivery. It names no agent, so the clause is still delivery.
            # (#626) "Trained with colleagues" puts the candidate among the trainees, not in front of them: "with" right after the verb means
            # the gerund exception does not apply, so "... by visiting instructors" is training received.
            if not be_before and rest[:1] not in (["with"], ["alongside"]) and set(rest[:3]) & _PEOPLE and after_by[:1] and after_by[0].endswith("ing"):
                continue
            if set(after_by) & people:
                return True
        elif be_before and set(rest) & people:
            return True  # "was taught ... colleagues" without a "by" phrase
    return False


def _light(words: list[str], learning_named: bool) -> bool:
    """Observed, interested, introductory or coursework-only wording, for a requirement that does not name learning."""
    if learning_named:
        return False
    if _received_from_people(words):
        return True
    light = set(words) & _LIGHT_WORDS
    if _delivers_training(words):
        light -= _DELIVERY_LIGHT
    return bool(light)


def _subject(words: list[str]) -> list[str]:
    """(#624) The words before the clause's first verb: its subject, when one is written. A clause that opens with its verb ("Holds a
    forklift certification as a warehouse supervisor") has no written subject, so a role noun after the verb is not a third party."""
    for i, word in enumerate(words):
        if word in _SUBJECT_STOP:
            return words[:i]
    return words


def _about_someone_else(words: list[str]) -> bool:
    """(#621, #623, #624) A clause whose subject names another person ("another", "someone", "they", a supervisor, manager or colleague) is
    about someone else's action or credential, not the candidate's. A first-person subject ("I", "we") makes it the candidate's. "My
    supervisor holds a forklift certification" is the supervisor's; "Holds a forklift certification as a warehouse supervisor" is not."""
    subject = set(_subject(words))
    if subject & _FIRST_PERSON_SUBJECT:
        return False
    return bool(subject & _OTHER_PEOPLE_SUBJECT)


def _future(words: list[str]) -> bool:
    """(#624) A clause about what the candidate will or hopes to do is not a claim they hold now. "Expires next year" describes a credential
    that is valid now, so "next" counts only where no expiry word is present."""
    if set(words) & _FUTURE_WORDS:
        return True
    return "next" in words and not set(words) & _EXPIRY_WORDS


def _is_year(word: str) -> bool:
    return len(word) == 4 and word.isdigit()


def _valid_to_start(words: list[str]) -> bool:
    """(#627, #629) A clause that opens with an expiry phrase ("valid through", "good until", "valid to") states the expiry of the credential before it."""
    return len(words) > 1 and words[1] in _EXPIRY_PHRASE.get(words[0], ())


def _expiry_points(words: list[str]) -> list[tuple[int, int]]:
    """(#627) Each expiry in a clause, as (the index of its expiry word or of "valid", the index where its date is searched from). An expiry
    word is "expiring", "expires", "expiry" or "expiration". "valid" starts one only when "through", "until" or "till" follows it."""
    points: list[tuple[int, int]] = []
    for j, word in enumerate(words):
        if word in _EXPIRY_WORDS:
            points.append((j, j + 1))
        elif word in _EXPIRY_PHRASE and words[j + 1: j + 2] and words[j + 1] in _EXPIRY_PHRASE[word]:
            points.append((j, j + 2))
    return points


def _dated_names(words: list[str], j: int) -> set[str]:
    """(#627) The roots of the words that name the credential an expiry at j dates. Articles, linking words, years and credential words are
    passed over first, so "Earned forklift certification in 2025 with an expiration date" names the forklift certification. The name is the run
    of other words before that, so "followed by separate CPR expiry" names the CPR and not the forklift certification before it."""
    skip = _ARTICLES | _EXPIRY_LINKS | _CREDENTIAL_WORDS
    k = j - 1
    while k >= 0 and (words[k] in skip or _is_year(words[k])):
        k -= 1
    names: set[str] = set()
    while k >= 0:
        word = words[k]
        if word in skip or _is_year(word):
            # (#629) A bridge word between two name words belongs to the name, so "operation of forklifts certification" names both words.
            if word in _NAME_BRIDGES and names and k >= 1 and not (words[k - 1] in skip or _is_year(words[k - 1])):
                k -= 1
                continue
            break
        names.add(_root(word))
        k -= 1
    return names


def _expiry_for(words: list[str], required: list[str]) -> tuple[int | None, set[int]]:
    """(#627) The year the requirement's own credential expires, and the indexes of the years that date other credentials. An expiry dates the
    requirement only when its name covers every required component. "Holds a forklift certification with separate CPR certification expiring
    2025" dates the CPR, so the held forklift certification keeps no expiry from that clause. (#625, #626) The first dating expiry decides."""
    expires: int | None = None
    other: set[int] = set()
    for j, start in _expiry_points(words):
        year_at = next((k for k in range(start, len(words)) if _is_year(words[k])), None)
        if year_at is None:
            continue
        if all(_covers(_dated_names(words, j), c) for c in required):
            if expires is None:
                expires = int(words[year_at])
        else:
            other.add(year_at)
    return expires, other


def _dated_before_this_year(words: list[str], required: list[str]) -> bool:
    """(#624) A credential dated before this year, with no present-tense holding word, describes a past holding: "Had a forklift certification
    in 2010". "Holds a forklift certification since 2015" is held now. A year that is not before this year ("valid through 2027") is not past.
    (#625) When the clause also names the year the credential expires, that year decides whether it is current: "Earned forklift certification
    in 2025, expiring 2028" is current, and "Earned ... in 2019, expiring 2021" is not. Dates are read as written, never guessed.
    (#626) An explicit expiry year that has passed controls over present-tense wording: "Holds a forklift certification expiring 2025" is not
    current without a renewal on record. (#627) Years that date another credential do not date this one, and "valid through 2025" is an
    expiry, so "Holds forklift certification valid through 2025" is not current."""
    expires, other = _expiry_for(words, required)
    years = [int(w) for k, w in enumerate(words) if _is_year(w) and k not in other]
    if not years:
        return False
    this_year = datetime.date.today().year
    if expires is not None:
        return expires < this_year
    if set(words) & _PRESENT_HOLDING:
        return False
    return min(years) < this_year


def _has_denial(words: list[str]) -> bool:
    return any(word in _DENIAL_WORDS for word in words)


def _starts_predicate(words: list[str]) -> bool:
    """(#623) Whether a coordinated clause opens its own claim ("wrote scripts") rather than adding an object ("SQL")."""
    return bool(words) and words[0] in _PREDICATE_STARTS


# (#734) Words ending in "ed" that describe the next word and are not something the candidate did.
_ED_ADJECTIVES = {"advanced", "automated", "based", "certified", "combined", "detailed", "experienced", "licensed", "limited", "mixed",
                  "related", "shared", "skilled", "specialized", "integrated", "qualified"}


def _past_action(word: str) -> bool:
    return word in _IRREGULAR_PAST or word.endswith("ed") and word not in _ED_ADJECTIVES


def _carries(words: list[str], joiner: str, negated: bool) -> bool:
    """(#623, #734) Whether what blocked the clause before reaches this one: it is joined on and opens no claim of its own. "Never used Python
    and SQL" lists two denied things; "never missed a shift and balanced the drawer" goes on to something the candidate did. After "never X or",
    what follows is denied too."""
    if not joiner or _starts_predicate(words):
        return False
    return joiner == "or" and negated or not (len(words) > 1 and _past_action(words[0]))


def clear_clauses(statement: str, blocks) -> tuple[list[list[str]], list[list[str]]]:
    """(#734) (kept, dropped): the clauses of a statement that may be evidence, and those `blocks` rejects or an earlier denial or rejection
    reaches."""
    kept: list[list[str]] = []
    dropped: list[list[str]] = []
    blocked = negated = False
    for words, joiner in _segments(statement):
        if blocked and _carries(words, joiner, negated):
            dropped.append(words)
            continue
        hit = bool(blocks(words))
        blocked, negated = hit or _has_denial(words), bool(set(words) & _VERBAL_NEGATION)
        (dropped if hit else kept).append(words)
    return kept, dropped


def _in_denial_scope(words: list[str], j: int) -> bool:
    """(#623) Whether the word at j is denied: a verbal negation ("was not used") reaches the whole clause, and any other denial word
    ("without", "no", "lack") reaches the words after it."""
    return any(word in _VERBAL_NEGATION or (word in _DENIAL_WORDS and i < j) for i, word in enumerate(words) if i != j)


def _credential_shown(words: list[str], required: list[str]) -> bool:
    """(#623) The candidate holds the credential, currently and in their own clause: "Holds a forklift certification", "Certified forklift
    operator". Paperwork about it, a denied credential ("used a forklift without a certification"), and an expired or lapsed one do not count.
    (#624) An application or request for it, and a credential dated before this year, do not count either."""
    if set(words) & (_NOT_CURRENT | _APPLICATION_WORDS) or _dated_before_this_year(words, required):
        return False
    for j, word in enumerate(words):
        if word not in _CREDENTIAL_WORDS or _in_denial_scope(words, j):
            continue
        if word in _SELF_CREDENTIAL or any(w in _HOLD_WORDS for w in words[max(0, j - 4): j]):
            return True
    return False


def _block_reason(words: list[str], components: list[str], learning_named: bool) -> str | None:
    """(#622, #623) Why a clause is not the candidate's own positive claim, or None when it may be evidence."""
    if _denied(words, components):
        return "denied"
    if _about_someone_else(words):
        return "someone-else"
    if _light(words, learning_named):
        return "light"
    if _future(words):
        return "future"
    if set(words) & _MENTION_WORDS:
        return "requirement-mention"
    return None


def only_helped(parts: list[list[str]]) -> bool:
    """(#734) The first action of a claim (its clause and what "and" adds to it) is helping, no "by ...ing" says what the candidate did to
    help, and nothing added opens a past action of its own ("assisted customers and reconciled invoices")."""
    words = [word for part in parts for word in part]
    first = next((w for w in words if w in _ASSIST_WORDS or w in _ACTION_VERBS), None)
    if first not in _ASSIST_WORDS or any(w == "by" and words[i + 1: i + 2] and words[i + 1].endswith("ing") for i, w in enumerate(words)):
        return False
    return not any(part and (part[0] in _IRREGULAR_PAST or part[0].endswith("ed") and part[0] not in _ASSIST_WORDS) for part in parts[1:])


def _fact_shows(requirement: str, fact, asked: str = "") -> str | None:
    """"met", "partial" or None: what one confirmed fact is verified evidence of, for a gap. One of the fact's own clauses must be the
    candidate's positive claim and show every required component, and a credential requirement must name a credential the candidate holds in
    that same clause (#623). A clause can no longer close a gap by borrowing another clause's words. The fact's category must be the
    requirement (the interview is built from those categories), except where its own words show two or more specific parts of it (#734).
    `asked` is the whole requirement where this one is a side of it: the category names the whole."""
    if not isinstance(fact, dict):
        return None
    need = _norm(requirement)
    cat = _norm(fact.get("category", ""))
    if not need or not cat:
        return None
    statement = str(fact.get("bullet_text", "") or "")
    if not _words(statement):
        return None
    components = _components(requirement)
    if not components:
        return None  # nothing specific enough to show
    specific = [c for c in components if c not in _GENERIC_ROOTS]
    if not any(cat == name or cat in name or name in cat for name in (need, _norm(asked) or need)) and len(specific) < 2:
        return None  # (#734) one word could match by chance in a fact about something else
    required = specific if len(specific) >= 2 else components  # one specific word alone is not the whole requirement
    learning_named = bool(_words(need) & _LEARNING_WORDS)
    credential_named = bool(_words(need) & _CREDENTIAL_WORDS)
    helping_named = bool(_words(need) & _ASSIST_WORDS)
    # (#734) set by the answer check when the member's answer said they helped, and the drafted sentence does not; their own edit ends it
    limited = fact.get("limited_to") == statement
    shown = None
    segments = _segments(statement)
    alternatives = _alternative_clauses(segments)  # (#626) clauses of an "or" part show neither alternative
    blocked: str | None = None  # why the clause before an "and", "or" or comma was not evidence; its coordinated objects inherit that reason
    negated = False  # (#734) that clause said "never", "not" or the like
    group: list[str] = []  # (#624) the words of one predicate: its clause and the coordinated objects that add to it
    parts: list[list[str]] = []  # (#734) the same words, clause by clause
    for index, (words, joiner) in enumerate(segments):
        if index in alternatives:
            continue
        if blocked and _carries(words, joiner, negated):
            continue  # "Never used Python, Java and SQL": the listed objects are denied too
        reason = _block_reason(words, components, learning_named)
        # Any denial word carries to the objects after "and" or "or", even one whose scope does not name the requirement ("Never used
        # Python and SQL" carries "never" to "SQL"). It is conservative: "Used Python without errors and SQL" also leaves SQL open.
        blocked = reason or ("denied" if _has_denial(words) else None)
        negated = bool(set(words) & _VERBAL_NEGATION)
        if reason:
            group, parts = [], []
            continue
        # (#624) Coordinated objects of one predicate are one claim: "Performed health and safety inspections" shows health and safety. A
        # clause that opens its own predicate ("... and wrote scripts") starts a new claim, so two claims still do not add up.
        # (#625) Only "and" adds to a predicate. An "or" joins alternatives: "Used either Python or SQL" does not show both, so the alternative
        # starts its own claim and cannot complete a requirement that the clause before it began.
        added = joiner == "and" and not _starts_predicate(words)
        group = (group + words) if added else list(words)
        parts = (parts + [words]) if added else [words]
        roots = {_root(w) for w in group}
        counted = {c for c in required if _covers(roots, c)}
        if _PROGRAM_ROOT in required and roots & _BUILT_PROGRAM_NOUNS and roots & _BUILD_VERBS:
            counted.add(_PROGRAM_ROOT)
        if counted != set(required):
            continue  # every required component must be shown by one predicate's clause and objects; two claims do not add up to one
        if credential_named and not _credential_shown(group, required):
            continue
        if not limited and (helping_named or not only_helped(parts)):
            return "met"
        shown = "partial"
    return shown


# (#734) What follows "or" here does not name a second choice.
_NOT_A_CHOICE = re.compile(r"^(?:equivalent|related|similar|comparable|other)\b", re.I)
# (#734) "CPR or first aid certification" and "Certification in CPR or first aid" share the certificate between both sides: doing either
# thing without it meets neither. A side that names its own kind of thing ("forklift experience", "a degree") takes nothing from the other.
_SHARED_HEAD = {"certification", "certifications", "certificate", "certificates", "license", "licenses", "licence", "licensure", "permit",
                "credential", "credentials"}
_SHARED_LEAD = re.compile(r"^(?:certified|licensed|accredited|(?:certification|certificate|licen[sc]e)s?\s+(?:in|for|as|of))(?=\s)", re.I)
_OWN_KIND = _CREDENTIAL_WORDS | {"experience", "background", "training", "course", "courses", "coursework", "class", "classes", "degree",
                                 "degrees", "diploma", "ged", "knowledge", "skill", "skills", "ability", "card", "registration", "clearance",
                                 "apprentice", "apprenticeship", "trainee", "intern", "student"}


def _shared_head(side: str) -> str:
    """The certificate or licence word a side ends with, or ""."""
    words = _WORD.findall(side.lower())
    return words[-1] if words and words[-1] in _SHARED_HEAD else ""


def _sides(requirement: str) -> list[str]:
    """(#734) The sides of "X or Y", each with the certificate or licence word the two share."""
    sides = [side.strip(" ,") for side in re.split(r"\s+(?:and\s*/\s*or|or)\s+", _PAREN.sub(" ", requirement or "").strip(), flags=re.I)]
    if len(sides) > 1 and not any(_NOT_A_CHOICE.match(s) for s in sides):
        head, lead = _shared_head(sides[-1]), _SHARED_LEAD.match(sides[0])
        if head:
            sides = [s if _words(s) & _OWN_KIND else f"{s} {head}" for s in sides]
        if lead:
            sides = [s if _words(s) & _OWN_KIND else f"{lead.group(0)} {s}" for s in sides]
    return sides


def _choices(requirement: str) -> list[str]:
    """(#734) "Python or SQL" offers a choice: either side meets it. "A degree or equivalent experience" stays one requirement."""
    sides = _sides(requirement)
    if len(sides) == 2 and not any(_NOT_A_CHOICE.match(s) for s in sides) and all(1 <= len(_components(s)) <= 3 for s in sides):
        return sides
    return [requirement]


def _confirmed(requirement: str, confirmed_facts: list[dict]) -> str | None:
    """A gap the candidate confirmed in the interview or typed for this resume, judged by the fact's own statement (see _fact_shows)."""
    shown = {_fact_shows(choice, fact, requirement) for choice in _choices(requirement) for fact in confirmed_facts or []}
    return "met" if "met" in shown else "partial" if "partial" in shown else None


def _weight(importance: str) -> int:
    return WEIGHT.get(importance, WEIGHT["preferred"])


def compute_job_fit(match_report: dict, confirmed_facts: list[dict] | None = None) -> dict | None:
    """Returns the fit, or None when the comparison did not include the list of
    requirements already met (nothing honest to divide by)."""
    if not isinstance(match_report, dict) or "requirements_met" not in match_report:
        return None
    inventory = match_report.get("inventory")
    if isinstance(inventory, dict) and inventory.get("complete") is False:
        return None  # (#734) a requirement is missing from the lists, or they contradict each other: no grade rests on them
    met = [m for m in (match_report.get("requirements_met") or []) if isinstance(m, dict)]
    gaps = [g for g in (match_report.get("required_qualification_gaps") or []) if isinstance(g, dict)]
    if not met and not gaps:
        return None

    earned = 0.0
    total = 0
    closed = 0
    counts = {"met": len(met), "partial": 0, "missing": 0}
    open_gaps = []
    for m in met:
        w = _weight(m.get("importance"))
        total += w
        earned += w
    for g in gaps:
        w = _weight(g.get("importance"))
        total += w
        shown = _confirmed(g.get("requirement", ""), confirmed_facts or [])
        if shown == "met":
            earned += w
            counts["met"] += 1
            closed += 1
            continue
        status = g.get("status") if g.get("status") in CREDIT else "missing"
        if shown == "partial" and status == "missing":
            status, g = "partial", {**g, "status": "partial"}
        earned += w * CREDIT[status]
        counts[status] += 1
        open_gaps.append(g)

    pct = round(earned / total * 100) if total else 0
    _, letter, band, title, verdict = next(b for b in BANDS if pct >= b[0])

    open_gaps.sort(key=lambda g: (g.get("importance") != "required", g.get("status") != "missing"))
    return {
        "pct": pct,
        "letter": letter,
        "band": band,
        "title": title,
        "verdict": verdict,
        "counts": counts,
        "closed_by_interview": closed,
        "open_gaps": [
            {
                "requirement": g.get("requirement", ""),
                "importance": g.get("importance", "preferred"),
                "status": g.get("status", "missing"),
                "how_to_close": g.get("how_to_close", ""),
            }
            for g in open_gaps[:6]
        ],
    }
