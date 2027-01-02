"""Where each statement on a finished resume came from (Priority 1, PR-2). No AI, no migration.

The evidence rule: a substantive claim may appear on the resume only if the candidate's own history states it, and a bullet only in the role where
it was stated. The writer can still weave in the posting's own vocabulary or borrow a phrase from another role; the checks before this one
cover figures, struck qualifications and verb strength, not those two. This module compares what was written with what the candidate saved:

  bullets   every bullet is compared with the saved entry of the SAME role (its title, employer, sentences and role skills). A harmless
            paraphrase (at most one new word, nothing from another role or the posting) is kept and listed as "kept, not verified". Anything else is
            a new factual assertion: words from another role, the posting's wording, or two or more new content words. It is put back to the
            candidate's own sentences for that role (all the ones it draws on), or held out when none covers it. A resume role that cannot be
            matched to a saved role is kept, named as unverified and not checked.
  summary   a sentence that places the candidate in the posting's role name ("well suited to a customer success environment") when their history
            does not say it, or that states a posting requirement the plan marks "none", is left out.
  skills    a skill that is a posting term the plan marks "none", is built from posting wording the history never states, or is a transferable term
            whose words are each in the history but never together ("Scheduling Calls"), and that the plan does not back, is removed.

Nothing is rewritten by a model: a line is kept, put back to the candidate's own words, or left out and reported. Words are compared by their
first five letters so a different ending is not a difference. Limits: it cannot see a new combination of words that each appear somewhere in the
history ("Scheduling Calls"); the term plan and its hedge checks cover that.
"""
import re
from bisect import bisect_left, bisect_right

from career import resume_quality as rq

# The profile text ties a saved skill to its role as "Skill: name - why". That line is evidence for the role. It is the system's own label,
# never a duty: it is not restored onto a résumé, and a drafted line that carries it is left out.
_SKILL_LABEL = re.compile(r"^\s*(?:[-*\u2022]\s*)?(?:transferable\s+)?skill\s*:\s*", re.I)
_ROLE_HEADER = re.compile(r"^-\s+(.+?)\s+at\s+(.+?)(?:\s+\(([^)]*)\))?\s*$")
_SECTION = re.compile(r"^[A-Z][A-Z &()/\-]+(?:\s*\([^)]*\))?:\s*$")
_PARTS = re.compile(r"\s*(?:&|/|,|\band\b)\s*", re.I)
# (#724) Where a sentence says the person worked with something ("experienced with spreadsheets", "used spreadsheets").
_WORK_CLAIM = re.compile(r"\b(?:(?:experienced|experience|proficient|skilled|expertise)\s+(?:in|with|of|using)|used|using|work(?:ed|ing)\s+(?:with|on))\b", re.I)
_CLAIM_PARTS = re.compile(r"\b(?:and|plus|as well as|with|while|after|before|since)\b|&", re.I)
# Not a claim of work: a later part that names a qualification ("... and certified in welding"), or a part that says it was during study.
_QUALIFICATION = re.compile(r"\b(?:certified|certificates?|certifications?|coursework|courses?|degree|diploma|licen[cs]ed?|studie[ds]|studying|trained (?:in|on)|holds?)\b", re.I)
_DURING_STUDY = re.compile(r"\b(?:in|during|through|from)\s+(?:(?:an?|the|my)\s+)?(?:[\w-]+\s+){0,3}?(?:course(?:work)?|class(?:es)?|training|studies|program)\b", re.I)
# An approved sentence that says what the person has not done ("Never handled cash") vouches for no headline phrase or heading (#724).
_NEGATED = re.compile(r"\b(?:not|never|cannot)\b|n['\u2019]t\b", re.I)
# (#724) Where an approved sentence names what a course was about ("a course in laminating", "completed forklift training"). The subject ends
# at a preposition, a time or a new clause. A pattern that is not here leaves the sentence as it was.
_NEXT_THOUGHT = (r"(?:at|from|with|for|during|through|in|on|to|by|into|as|last|this|next|back|where|which|who|that|when|while|whilst|because|so|"
                 r"then|after|before|until|since|following|prior|alongside|besides|plus|or|using|now|also|earlier|later|recently|previously|"
                 r"currently|every|each|ago|one|two|three|four|five|six|seven|eight|nine|ten|several|\d+|i|my|we|he|she|they)(?![\w-])")
_SUBJECT_WORD = rf"(?!{_NEXT_THOUGHT}|(?:and|&)(?!\w))[\w+#][\w&'+#/-]*"
# "laminating and bookkeeping" is two subjects; "laminating and cleaning floors" is a subject and then something the person did. Past "and" or a
# comma, only the bare name of a subject carries it on: a word that reads as one (or is written with a capital), with nothing hanging from it.
_SUBJECT_ENDS = (r"(?=\s*(?:[.,;:!?()]|$)|\s*&|\s+(?:and|skills|techniques|basics|awareness|practice|principles|theory|level|at|from|with|for|"
                 r"during|through|in|on|last|this|back|where|which|that|ago)(?![\w-]))")
_ANOTHER_SUBJECT = (r"(?=(?:[a-z]*[aeiouy][a-z]*ing|[a-z]+(?:tion|sion|ship|ness|ity|ics|ogy|aphy|omy)|sales|hygiene|safety|science|health|maths?|"
                    r"maintenance|compliance|insurance|management|development|delivery|first aid|(?-i:[A-Z][\w+#-]*))(?![\w-])"
                    + _SUBJECT_ENDS + ")")
_SUBJECT = (rf"(?P<subject>{_SUBJECT_WORD}(?:(?:\s+|\s*,\s*(?:(?:and|&)\s+)?{_ANOTHER_SUBJECT}|\s+(?:and|&)\s+{_ANOTHER_SUBJECT})"
            rf"{_SUBJECT_WORD}){{0,7}})")
_NOT_A_COURSE = r"(?!\s+(?:register|attendance|fees?|records?|materials?|schedule|bookings?|list|desk|room|assistant|mail|post|delivery|of)\b)"
# The words between a study verb and its course noun. A preposition or article means the noun belongs to something else ("checks before class").
_BEFORE_NOUN = (r"(?P<subject>(?:(?!(?:experience|in|on|of|to|for|with|and|or|at|by|from|before|after|during|near|into|over|under|since|until|"
                r"than|then|as|per|the|a|an|my|our|up|out|all|every|each|while|whilst|when|but|so|now|also|requiring|needing|involving|including|"
                r"using|without|following|prior|alongside|besides|plus|who|which|that|where)\b)[\w+#][\w&'+#/-]*\s+){0,5}?)")
_STUDY_VERB = r"(?:took|take|taken|taking|completed?|completing|attended|attending|passed|earned|received|obtained|enrolled\s+(?:in|on))"
_EVERYDAY_VERB = r"(?:finished|got|did|done|holds?|have|has|(?:went|been)\s+on)"
_NOT_A_TIME = (r"(?!(?:the\s+)?(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|weekends?|mornings?|evenings?|afternoons?|nights?|summer|winter|"
               r"spring|fall|autumn|site|campus|person)\b|(?:january|february|march|april|may|june|july|august|september|october|november|december)\b|\d)")
_IN_A_PLACE = r"(?!(?:the|a|an|my|our|their|this)\s)"  # "a course in the library", "trained in the kitchen": a place, not a subject
_COURSE_SUBJECTS = [re.compile(p, re.I) for p in (
    # "a course in laminating"; "a class on Fridays" names a day, not a subject
    rf"\b(?:course(?:work|s)?|class(?:es)?|workshop|module|lessons|certificate|certification|diploma|degree|certified)\s+(?:in\s+{_IN_A_PLACE}|(?:on|about)\s+)"
    rf"(?:(?:how\s+to|(?:an?\s+)?introduction\s+to)\s+)?{_NOT_A_TIME}{_SUBJECT}",
    rf"\btrained\s+in\s+{_IN_A_PLACE}(?!(?:\d+\s+)?new\b){_SUBJECT}",
    rf"\b(?:have|has|had|received|completed|attended|took)\s+(?:(?:some|formal|basic)\s+)?training\s+(?:in\s+{_IN_A_PLACE}|on\s+){_SUBJECT}",
    # study: at a school or on a course, now, or a sentence that says nothing else ("I studied bookkeeping.")
    rf"\bstudied\s+{_SUBJECT}(?=\s+(?:at|in)\s+(?:(?:an?|the|my)\s+)?(?:[\w-]+\s+){{0,3}}?(?:school|college|university|institute|academy|course)\b)",
    rf"(?:\b(?:am|i'm|currently|still)\s+|^(?:i\s+)?)studying\s+(?!(?:the|a|an|my|our|each|all)\b){_SUBJECT}",
    r"^(?:(?:i|i've|i have)\s+)?studied\s+(?!(?:the|a|an|my|our|each|all)\b)(?P<subject>[\w&'+#-]+(?:\s+[\w&'+#-]+)?)[.!]?$",
    # "took a laminating course", "completed forklift training"; the everyday verbs need "a", "an" or "my"
    rf"\b(?:{_STUDY_VERB}\s+(?:(?:an?|the|my|our|some|this|that|\d+|one|two|three)\s+)?|{_EVERYDAY_VERB}\s+(?:an?|my)\s+)"
    rf"{_BEFORE_NOUN}(?:course(?:work|s)?|training|module|certificate|certification|diploma|degree|licen[cs]e)\b{_NOT_A_COURSE}",
    # a class, lessons or a workshop can also be a place or a thing run: "the" does not make it study
    rf"\b(?:{_STUDY_VERB}\s+(?:(?:an?|my|some)\s+)?|{_EVERYDAY_VERB}\s+(?:an?|my)\s+){_BEFORE_NOUN}(?:class(?:es)?|lessons|workshop)\b{_NOT_A_COURSE}",
    # what the course dealt with, or what was learned on it
    rf"\b(?:course(?:work)?|class|workshop|module)\s+(?:covered|included|taught\s+(?:me\s+|us\s+)?(?:(?:how\s+to|about)\s+)?)\s*{_SUBJECT}",
    rf"\b(?:course|class|workshop|module)\b[^.;]{{0,60}}?\b(?:where|in\s+which)\s+(?:i|we)\s+(?:learn(?:ed|t)|studied|practi[cs]ed)\s+"
    rf"(?:(?:how\s+to|about)\s+)?{_SUBJECT}",
    # a course named on its own: "Laminating course."
    r"^(?:(?:an?|my)\s+)?(?P<subject>(?:(?!(?:the|a|an|on|in|at|after|to|of|my|our|and|golf|obstacle|main|race|assault|run|runs|teach|teaches|"
    r"lead|leads|give|gives|help|helps|assist|assists|manage|manages|plan|plans|set|sets|keep|keeps|ran|led|gave|taught|kept|cut|cuts)\b)"
    r"(?![\w-]+ed\b)[\w&'+-]+\s+){1,3})(?:course|certificate|certification|diploma)(?:\s*\(?\d{4}\)?)?\.?$",
)]
# The whole of it happened in a course: "Used spreadsheets in a course". A golf or obstacle course is a place.
_IN_COURSE = re.compile(r"\b(?:(?:in|during|as part of)\s+(?:(?:an?|the|my)\s+(?:(?!(?:golf|obstacle|main|race|assault)\b)[\w-]+\s+){0,2}?"
                        r"course(?:work)?|my\s+(?:studies|classes|degree|diploma))\b(?!\s+(?:register|of)\b)"
                        r"|learn(?:ed|t)\b[^.]{0,60}?\bon\s+(?:an?|my)\s+(?:(?!(?:golf|obstacle)\b)[\w-]+\s+){0,2}?course\b)", re.I)
# The sentence also says the person does it at work, or ran or taught the course: then it counts as it did before.
_DONE_AT_WORK = re.compile(
    r"\bat work\b|\bon[\s-]the[\s-]job\b|\bon shift\b|\b(?:at|in) my (?:job|role|position|workplace)\b|\b(?:i now|now i)\b"
    r"|\b(?:daily|every day|each day|every shift)\b(?!\s+(?:[\w-]+\s+){0,2}?(?:course|class|lesson|training))"
    r"|\b(?:teach(?:es|ing)?|taught|deliver(?:s|ed|ing)?|ran|runs?|lead(?:s|ing)?|led|gave|give[sn]?|giving|provid(?:e|es|ed|ing)|"
    r"organi[sz](?:e|es|ed|ing)|design(?:s|ed|ing)?|facilitat(?:e|es|ed|ing)|conduct(?:s|ed|ing)?|assist(?:s|ed|ing)?|help(?:s|ed|ing)?|"
    r"set(?:s|ting)? up)\b(?:\s+[\w'-]+){0,4}?\s+(?:course|class|training|workshop|lesson|module)(?:e?s)?\b", re.I)
_A_WORD = re.compile(r"\w")
_CONTRAST = re.compile(r";|\b(?:but|however|although|though)\b", re.I)
# Where a sentence starts on another thing the person did, how it says it moved on, and "a course where ..." (still the course).
_CLAUSE_BREAK = re.compile(r"(?:,|\b(?:and|then)\b)\s*(?=(?:i|then|now|also|later|[a-z]+ed|made|wrote|built|sold|sent|ran|kept|took|did|gave|led)\b)"
                           r"|(?=\b(?:i|after|before|until|since|following|while|whilst|when)\b)", re.I)
_MOVES_ON = re.compile(r"\b(?:then|later|now|since|afterwards?|before|until|while|whilst|when|also|outside|separately|meanwhile|alongside|"
                       r"(?<!look )(?<!looked )(?<!looking )after)\b", re.I)
_WHERE = re.compile(r"[\s,]*(?:where|in which)\b", re.I)
# Words any credential title uses. They do not name what was studied, so they never make a duty a "course" claim.
_CREDENTIAL_WORDS = ("handling handle management manage service services training course class program certificate certification certified "
                     "degree diploma associate bachelor master introduction fundamentals basic basics level studies general national")
_POSITIONING = re.compile(r"\b(?:well|ideally|perfectly|uniquely)\s+suited\b|\b(?:strong|great|good|ideal)\s+(?:fit|candidate|match)\b|\bready\s+to\s+(?:join|contribute|step)\b|\bpassionate\s+about\b", re.I)


def is_skill_label(line: str) -> bool:
    return bool(_SKILL_LABEL.match(str(line or "")))


def stems(text: str) -> set[str]:
    return {r[:5] for r in rq.distinct_roots(text)}


def parse_profile(profile_text: str) -> tuple[list[dict], str]:
    """(roles, everything else). A role is {title, organization, text, sentences}; `text` holds its title, employer and every line under it,
    `sentences` the candidate's own sentences for it. The rest (skills, education, certificates, languages) is general evidence, tied to no role."""
    roles: list[dict] = []
    general: list[str] = []
    current = None
    in_experience = False
    for raw in (profile_text or "").splitlines():
        line = raw.rstrip()
        if not line.strip():
            current = None
            continue
        if _SECTION.match(line.strip()):
            in_experience = line.strip().upper().startswith("EXPERIENCE")
            current = None
            continue
        header = _ROLE_HEADER.match(line) if in_experience else None
        if header:
            current = {"title": header.group(1).strip(), "organization": header.group(2).strip(), "lines": []}
            roles.append(current)
        elif current is not None and line.startswith(" "):
            current["lines"].append(re.sub(r"^\s*[*\-•]\s*", "", line).strip())
        else:
            general.append(re.sub(r"^\s*[*\-•]\s*", "", line).strip())
    out = []
    for r in roles:
        body = "\n".join(r["lines"])
        printable = "\n".join(line for line in r["lines"] if not _SKILL_LABEL.match(line))
        out.append({"title": r["title"], "organization": r["organization"], "text": f"{r['title']} {r['organization']}\n{body}",
                    "sentences": [s for s in rq._evidence_sentences(printable) if s]})
    return out, "\n".join(general)


def _course_spans(part: str) -> list[tuple[int, int]]:
    """The stretches of `part` that happened in a course (#724): the clause that names it ("I used a laminator in a course"), not what comes
    after. A course named first ("In my course, I ...") or followed by "where ..." covers what follows, until the sentence moves on."""
    breaks = [0] + [b.end() for b in _CLAUSE_BREAK.finditer(part)]
    moves = [m.start() for m in _MOVES_ON.finditer(part)] + [len(part)]
    spans = []
    for found in _IN_COURSE.finditer(part):
        start, end = breaks[bisect_right(breaks, found.start()) - 1], found.end()
        opens = not _A_WORD.search(part, start, found.start())
        if opens or _WHERE.match(part, end):
            end = moves[bisect_left(moves, end)]
        spans.append((start, end))
    return spans


def _studies(facts_text: str) -> tuple[str, str]:
    """(what the courses named in the approved facts were about, everything else in those facts) (#724). "I took a course on laminating" gives
    ("laminating", "I took a course on"): the subject is study, and the rest of the sentence is still the person's own account."""
    studied, said = [], []
    for sentence in rq._evidence_sentences(facts_text):
        for part in (p for p in _CONTRAST.split(sentence) if p.strip()):
            rest, done_to = list(part), 0
            if not _DONE_AT_WORK.search(part) or _NEGATED.search(part):  # "never used it at work" vouches for nothing
                spans = _course_spans(part) + [m.span("subject") for pattern in _COURSE_SUBJECTS for m in pattern.finditer(part)]
                for start, end in sorted(spans):
                    start = max(start, done_to)  # stretches can overlap
                    if start < end:
                        studied.append(part[start:end])
                        rest[start:end] = " " * (end - start)
                        done_to = end
            said.append("".join(rest))
    return "\n".join(studied), "\n".join(said)


def _course_only(profile_text: str, studied: str, said: str) -> set[str]:
    """The subject words only a degree, certification or course holds (#724). A course is not work experience: such a word may not become a
    duty or a claim of experience. The school's or issuer's name and words any credential title uses do not count, and neither does a word
    the person's roles, skills or the rest of their confirmed facts also say. `studied` and `said` are the approved facts, split by _studies."""
    course, other, section = [studied], [said], ""
    for line in (profile_text or "").splitlines():
        if _SECTION.match(line.strip()):
            section = line.strip()
        elif section.startswith(("EDUCATION", "CERTIFICATIONS")):
            if line.startswith("- "):  # "- School: Degree, Field (year)" or "- Name — Issuer (year)"
                entry = re.sub(r"\([^()]*\)\s*$", "", line[2:])
                course.append(entry.partition(": ")[2] if section.startswith("EDUCATION") else entry.split(" — ")[0])
        else:
            other.append(line)
    return stems("\n".join(course)) - stems("\n".join(other)) - stems(_CREDENTIAL_WORDS)


def _claimed_words(sentence: str) -> str:
    """The words a sentence says the person has worked with (#724): what follows each work claim, up to the end of its clause, leaving out
    the parts that are about a qualification or study."""
    claimed: list[str] = []
    for claim in _WORK_CLAIM.finditer(sentence):
        first, *later = _CLAIM_PARTS.split(rq._clause_object(sentence[claim.end():]))
        claimed += [part for part in (first, *(p for p in later if not _QUALIFICATION.search(p))) if not _DURING_STUDY.search(part)]
    return " ".join(claimed)


def _same(a: str, b: str) -> bool:
    return bool(a) and rq.distinct_roots(a) == rq.distinct_roots(b) and bool(rq.distinct_roots(a))


def _match_role(job: dict, roles: list[dict]) -> dict | None:
    title = rq.distinct_roots(job.get("title", ""))
    subtitle = job.get("subtitle", "")
    for role in roles:
        if title == rq.distinct_roots(role["title"]) and rq.distinct_roots(role["organization"]) <= rq.distinct_roots(subtitle):
            return role
    return None


def without_skill_labels(text: str) -> str:
    """The text without any sentence that is one of the profile's "Skill:" lines."""
    kept = [s.strip() for s in rq._SENTENCE_SPLIT.split(str(text or "")) if s.strip() and not _SKILL_LABEL.match(s.strip())]
    return " ".join(kept)


def _own_sentences_for(bullet: str, role: dict) -> list[str]:
    """Every saved sentence of this role that the bullet draws on: most of the sentence's own words are in the bullet (more than half, at
    least two; a very short sentence needs all of its words). A bullet that merges several of the candidate's sentences is put back to all of
    them, so nothing true is lost when it is restored."""
    wanted = stems(bullet)
    found = []
    for sentence in role["sentences"]:
        own = stems(sentence)
        shared = wanted & own
        if own and ((len(own) <= 2 and shared == own) or (len(shared) >= 2 and len(shared) * 2 > len(own))):
            found.append(sentence)
    return found


def _nearest_role(job: dict, roles: list[dict]) -> str:
    """The saved role that shares the most words with a resume role that could not be matched, for the notice ("did you mean ...")."""
    wanted = stems(f"{job.get('title', '')} {job.get('subtitle', '')}")
    best, best_score = "", 0
    for role in roles:
        score = len(wanted & stems(f"{role['title']} {role['organization']}"))
        if score > best_score:
            best, best_score = f"{role['title']} at {role['organization']}", score
    return best


def _words_for(text: str, wanted: set[str]) -> list[str]:
    return [w for w in re.findall(r"[A-Za-z][A-Za-z'\-]*", text) if stems(w) & wanted]


# ---- organising headings: the closed allowlist (v1, approved) and the four guards that decide whether a Skills group label part is only a heading
# A heading is a generic category word ("Tools", "Operations & Tools"); it asserts nothing, the skills under it carry the claims. A label that names a
# skill or domain ("Customer Service", "Customer Success") is a qualification and keeps the full evidence decision. Applies to Skills group labels ONLY
# (never headline phrases, summaries, skill items or bullets). The list is closed: an unknown word never qualifies, and nothing is added automatically.
HEADING_WORDS = frozenset({
    "tools", "operations", "team", "platforms", "systems", "technical", "technology", "applications", "software", "core", "key", "additional",
    "other", "general", "environments",
})
_TOKEN = re.compile(r"[a-z0-9]+")


def _token(word: str) -> str:
    """One lower-case word with a plural ending removed ('tools' and 'tool' are the same word). Whole words only: no stems, no prefixes."""
    if len(word) > 3 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


def _tokens(text: str) -> list[str]:
    """Capitalisation and punctuation normalised ('Customer-Service' and 'customer service' agree), whole words in order."""
    return [_token(w) for w in _TOKEN.findall((text or "").lower())]


_HEADING_TOKENS = frozenset(_token(w) for w in HEADING_WORDS)


def _content(tokens: list[str]) -> list[str]:
    """The words that say something: filler words ('support', 'skills', 'and') are dropped, as everywhere else in this module."""
    return [t for t in tokens if rq.distinct_roots(t)]


def _has_phrase(haystack: list[str], needle: list[str]) -> bool:
    """True when `needle` appears in `haystack` as a run of complete words in order (no substring matches)."""
    n = len(needle)
    return n > 0 and any(haystack[i:i + n] == needle for i in range(len(haystack) - n + 1))


def _vocabulary_ok(content: list[str]) -> bool:
    """Guard 1, closed vocabulary: at least one content word, and every content word is on the allowlist. An unknown word is never a heading."""
    return bool(content) and all(t in _HEADING_TOKENS for t in content)


def _not_a_plan_term(tokens: list[str], plan_terms: list[str]) -> bool:
    """Guard 2, plan: the label does not equal, contain or sit inside any plan term, at ANY support level (literal, related, transferable, none)."""
    for term in plan_terms:
        t = _tokens(term)
        if _has_phrase(t, tokens) or _has_phrase(tokens, t):
            return False
    return True


def _not_a_posting_phrase(tokens: list[str], posting_tokens: list[str]) -> bool:
    """Guard 3, posting, independent of the plan: a label of two or more words that the posting itself names as a phrase is a requirement. Every word
    counts here, filler included, so "Technical Support" is caught even though "support" is filler elsewhere."""
    return len(tokens) < 2 or not _has_phrase(posting_tokens, tokens)


def _not_the_role_name(content: list[str], title_tokens: list[str]) -> bool:
    """Guard 4, job title: a label made only of the posting's job-title words ("Operations" for an Operations Associate role) is a role claim."""
    return not title_tokens or not set(content) <= set(_content(title_tokens))


def _is_heading(part: str, plan_terms: list[str], posting_text: str, posting_title: str) -> bool:
    tokens = _tokens(part)
    content = _content(tokens)
    return (_vocabulary_ok(content) and _not_a_plan_term(tokens, plan_terms)
            and _not_a_posting_phrase(tokens, _tokens(posting_text)) and _not_the_role_name(content, _tokens(posting_title)))


def _restore_summary_sentence(sentence: str, phrase: str, roles: list[dict], whole: set[str]) -> str:
    """Fix C (D-04). The ONE saved sentence of the candidate that a summary sentence draws on, or "" when no single saved sentence can safely stand in for
    it. Keyword overlap alone is not enough: (1) the words of the unsupported phrase are ignored, so the phrase itself cannot create a match; (2) at least
    two of the remaining words are in the saved sentence and more than half of the saved sentence's own words are in the draft; (3) exactly ONE saved
    sentence qualifies (never a collection of bullets, never two roles); (4) every remaining word the history DOES contain is covered by that sentence, so
    the replacement cannot drop part of the meaning. The words returned are the candidate's own, never ours."""
    rest = stems(sentence) - stems(phrase)
    known = rest & whole
    found = []
    for role in roles:
        for saved in role["sentences"]:
            own = stems(saved)
            shared = rest & own
            if own and len(shared) >= 2 and len(shared) * 2 > len(own) and saved not in found:
                found.append(saved)
    if len(found) != 1 or not known or known - stems(found[0]):
        return ""
    return found[0]


def audit_and_repair(resume: dict, profile_text: str, posting_text: str, facts_text: str = "", posting_title: str = "", terms: list[dict] | None = None,
                     own_roles: list[dict] | None = None, picked: list[str] | None = None) -> tuple[dict, dict]:
    """Returns (checked resume, report). report = {restored, held, skills_removed, skills_detail, notes, unverified_roles} with plain-language
    reasons; every list is empty when nothing needed to change. The input is not modified. own_roles[i] is the saved role behind job i when
    the caller already knows it (#720): names alone cannot tell "Target" from "Target Optical", or two jobs with one heading. picked (#724): the
    terms the member chose for this resume; given, every headline phrase and Skills group label must also be in the person's own words. A
    label left off for that reason alone is listed in report["unlisted"], not in the member's notice: it is the writer's heading, not theirs."""
    from career.term_pipeline import term_in_text  # imported here: term_pipeline imports this module

    roles, general = parse_profile(profile_text)
    backed_terms = [t["term"] for t in terms or [] if t.get("support") in ("literal", "related")]
    none_terms = [t["term"] for t in terms or [] if t.get("support") == "none"]
    transferable_terms = [t["term"] for t in terms or [] if t.get("support") == "transferable"]
    facts = stems(facts_text)
    studied, rest_of_facts = _studies(facts_text)  # (#724) what the facts' courses were about, and everything else in them
    done = stems(rest_of_facts)  # only this may back a duty
    general_stems = stems(general) | facts
    whole = set(general_stems)
    for r in roles:
        whole |= stems(r["text"])
    # the places a set of words can appear together in the candidate's history: a saved sentence, a skill, a certificate, a school, a confirmed fact
    units = [stems(s) for r in roles for s in r["sentences"]] + [stems(x) for x in (general + "\n" + (facts_text or "")).splitlines() if x.strip()]
    posting = stems(posting_text)
    course = _course_only(profile_text, studied, rest_of_facts)
    # (#724) one line of the person's own at a time: a role heading or sentence, a skill, a course, a fact, a term they picked
    said = general.splitlines() + [x for x in (facts_text or "").splitlines() if not _NEGATED.search(x)]
    own_lines = ([stems(line) for r in roles for line in r["text"].splitlines() + r["sentences"]]
                 + [stems(line) for line in said if line.strip()] + [stems(term) for term in picked or []])
    general_words = {r[:5] for r in rq._GENERAL_ROOTS}
    report = {"restored": [], "held": [], "skills_removed": [], "skills_detail": [], "labels": [], "notes": [], "unverified_roles": [], "unlisted": []}
    out = {**resume, "experience": [{**j, "bullets": list(j.get("bullets") or [])} for j in resume.get("experience") or []]}

    # ---- bullets: the same role only
    for i, job in enumerate(out["experience"]):
        role = own_roles[i] if own_roles is not None else _match_role(job, roles)
        if role is None:
            # Kept (nothing true is deleted) but named: its lines could not be compared with anything the candidate saved.
            report["unverified_roles"].append({"title": job.get("title", ""), "subtitle": job.get("subtitle", ""), "nearest": _nearest_role(job, roles)})
            continue
        own = stems(role["text"]) | done
        others: set[str] = set()
        names: dict[str, str] = {}
        for other in roles:
            if other is role:
                continue
            for st in stems(other["text"]) - general_stems:  # a skill, certificate or school is the candidate's own, not another role's
                others.add(st)
                names.setdefault(st, other["title"])
        where = f"bullet under \"{job.get('title', '')}\""
        kept: list[str] = []
        for drafted in job["bullets"]:
            bullet = without_skill_labels(drafted) if "skill" in str(drafted).lower() else drafted
            if not bullet:
                continue  # only the internal label: nothing the candidate wrote is lost
            new = stems(bullet) - own
            borrowed = new & others
            posting_only = (new & posting) - borrowed
            detail = new - general_stems
            # Harmless paraphrase: no more than one new word (a different verb) and nothing from another role or the posting. Anything else is
            # a new factual assertion and is never kept as written.
            if not borrowed and not posting_only and len(detail) < 2 and not (new & course):
                if detail:
                    report["notes"].append({"where": where, "text": bullet, "words": _words_for(bullet, detail)})
                kept.append(bullet)
                continue
            if borrowed:
                reason = "uses wording from your " + " and ".join(sorted({names[st] for st in borrowed})) + " role"
            elif posting_only:
                reason = "uses the posting's wording, which your " + role["title"] + " entry does not say"
            else:
                reason = "adds new facts your " + role["title"] + " entry does not state"
            matches = _own_sentences_for(bullet, role)
            fresh = [m for m in matches if rq.distinct_roots(m) not in [rq.distinct_roots(b) for b in kept]]
            if fresh:
                kept.extend(fresh)
                report["restored"].append({"where": where, "before": bullet, "after": "; ".join(fresh), "basis": "put back to your own words for this role; the draft " + reason})
            elif matches:
                report["restored"].append({"where": where, "before": bullet, "after": "", "basis": "already stated in another line of this role; this one " + reason})
            else:
                report["held"].append({"where": where, "text": bullet, "problem": reason})
        job["bullets"] = kept

    # ---- summary: positioning under the posting's role name, or an unverified requirement stated as fact
    title_core = rq.distinct_roots(posting_title)
    if "skill" in str(out.get("summary", "")).lower():
        out["summary"] = without_skill_labels(out["summary"])
    sentences = [s for s in rq._SENTENCE_SPLIT.split(str(out.get("summary", "")).strip()) if s.strip()]
    keep_sentences = []
    history_text = f"{profile_text}\n{facts_text or ''}"  # the saved profile plus the confirmed facts: the two things that can back a statement
    confirm = "If it is true, add it as a confirmed fact or to your profile and rebuild."
    for sentence in sentences:
        places_in_role = bool(_POSITIONING.search(sentence)) and len(title_core) >= 2 and len(title_core & rq.distinct_roots(sentence)) >= 2
        states = next((t for t in none_terms if term_in_text(t, sentence)), "")
        if places_in_role or states:
            report["held"].append({"where": "summary", "text": sentence.strip(),
                                   "problem": "places you in the posting's role name" if places_in_role else f"states \"{states}\", which your history does not establish"})
            continue
        studied = _words_for(_claimed_words(sentence), course)
        if studied:  # (#724) named only by a course or degree: not something the person has done at work
            report["held"].append({"where": "summary", "text": sentence.strip(),
                                   "problem": f"states \"{studied[0]}\", which your history does not establish"})
            continue
        # Fix C: a transferable posting phrase stated as fact. Backed only when the saved history or a confirmed fact states it (the same decision as a
        # Skills label or a headline phrase). Otherwise: put back to the candidate's one matching saved sentence, or held. Never reworded.
        phrase = next((t for t in transferable_terms if term_in_text(t, sentence) and not term_in_text(t, history_text)), "")
        if not phrase:
            keep_sentences.append(sentence.strip())
            continue
        saved = _restore_summary_sentence(sentence, phrase, roles, whole)
        if saved and rq.distinct_roots(saved) in [rq.distinct_roots(k) for k in keep_sentences]:
            report["restored"].append({"where": "summary", "before": sentence.strip(), "after": "",
                                       "basis": f"already stated elsewhere in your summary; this one stated \"{phrase}\", which your history does not say. {confirm}"})
        elif saved:
            keep_sentences.append(saved)
            report["restored"].append({"where": "summary", "before": sentence.strip(), "after": saved,
                                       "basis": f"put back to your own words; the draft stated \"{phrase}\", which your history does not say. {confirm}"})
        else:
            report["held"].append({"where": "summary", "text": sentence.strip(),
                                   "problem": f"states \"{phrase}\", which your history does not say, and no single saved sentence of yours could replace it. {confirm}"})
    if [k.strip() for k in keep_sentences] != [x.strip() for x in sentences]:  # a sentence left out OR put back to the candidate's own wording
        out["summary"] = " ".join(keep_sentences)

    # ---- the ONE evidence decision for a short label (a skill, a headline phrase, a skills group label). Never a requirement the history does not
    #      establish, posting wording it never states, or a transferable term whose words never appear together in it ("Scheduling Calls" from
    #      scheduling staff and a call-centre job). A label the plan backs (it IS a literal or related term) stays. Returns the reason, or "".
    def unsupported(text: str) -> str:
        def is_term(t: str) -> bool:
            return term_in_text(t, text) or rq.distinct_roots(t) == rq.distinct_roots(text)

        # backed means the label IS a backed term; one that merely contains a backed term and adds a word ('Scheduling Calls') is checked on its own
        if any(rq.distinct_roots(t) == rq.distinct_roots(text) for t in backed_terms):
            return ""
        if any(is_term(t) for t in none_terms):
            return "a requirement your history does not establish"
        if (stems(text) - whole) & posting:
            return "uses the posting's wording, which your history does not say"
        words = stems(next((t for t in transferable_terms if is_term(t)), ""))
        # a recombination only: every word is somewhere in the history, but never together. A label with a word the history never uses
        # ("Customer Service" for "assisted customers") is not a recombination, so this rule leaves it alone; the posting-wording rule above
        # has already removed it when the posting names the label and no confirmed fact supports it.
        if len(words) >= 2 and words <= whole and not any(words <= u for u in units):
            return "a transferable skill: its words never appear together in your history, so it is shown as relevant experience, not as a skill"
        return ""

    def not_own_words(text: str) -> str:
        """(#724) A headline or a Skills group label names strengths, so each part of it must be in one line of the person's own. A single word
        only a course holds is a subject they studied, not a strength. A part with a figure is judged by the figure checks."""
        words = stems(text) - general_words
        if not words or re.search(r"\d", text):
            return ""
        if not (len(words) == 1 and words <= course) and any(words <= line for line in own_lines):
            return ""
        return "not established by your own history"

    def screen(text: str, where: str) -> str:
        """A headline phrase or a group label may join several ideas ("De-Escalation & Complaint Resolution"). Each part gets the decision; only the
        unsupported parts go, the rest is kept. Returns the text to print ("" when nothing is left)."""
        parts = [x.strip() for x in _PARTS.split(text) if x.strip()]
        kept, dropped, unlisted = [], [], []
        for part in parts:
            # a generic organising heading on a Skills group label is only a category; everything else gets the full evidence decision
            heading = where == "skills group label" and _is_heading(part, [t["term"] for t in terms or []], posting_text, posting_title)
            why = "" if heading else unsupported(part)
            # a plain organising heading ("Tools") claims nothing, so a group label made only of such words needs no history
            plain = where == "skills group label" and _vocabulary_ok(_content(_tokens(part)))
            if not why and picked is not None and not plain and not_own_words(part):
                if where == "skills group label":
                    unlisted.append(part)
                    continue
                why = not_own_words(part)
            (dropped if why else kept).append((part, why))
        for part, why in dropped:
            report["labels"].append({"where": where, "text": part, "why": why})
        report["unlisted"] += unlisted
        return text if not dropped and not unlisted else " & ".join(p for p, _ in kept)

    # ---- headline: every phrase between the bars gets the decision
    headline = str(out.get("headline", "") or "")
    if headline.strip():
        phrases = [x.strip() for x in headline.split("|") if x.strip()]
        shown = [screen(x, "headline") for x in phrases]
        if shown != phrases:
            out["headline"] = " | ".join(x for x in shown if x)

    # ---- skills: each item, and each group label, gets the decision. Removing a label never removes the supported skills under it.
    new_lines = []
    changed = False
    for line in out.get("skills") or []:
        if _SKILL_LABEL.match(line):
            line = _SKILL_LABEL.sub("", line).split(" \u2014 ")[0].strip()
            changed = True
        label, sep, rest = line.partition(":")
        grouped = bool(sep) and len(label) <= 40
        items = [i.strip() for i in (rest if grouped else line).split(",") if i.strip()]
        kept = []
        for item in items:
            why = unsupported(item)
            if why:
                report["skills_removed"].append(item)
                report["skills_detail"].append({"skill": item, "why": why})
                changed = True
            else:
                kept.append(item)
        shown_label = screen(label.strip(), "skills group label") if grouped else ""
        if grouped and shown_label != label.strip():
            changed = True
        if kept:
            new_lines.append(f"{shown_label}: {', '.join(kept)}" if grouped and shown_label else ", ".join(kept))
    if changed:
        out["skills"] = new_lines
    return out, report


def _removed_labels(report: dict) -> list[dict]:
    """Every label (a skill, a headline phrase, a group label) the check left out, ONCE per distinct label with every place it was left out."""
    found: dict[frozenset, dict] = {}
    detail = {d["skill"]: d["why"] for d in report.get("skills_detail") or []}
    rows = ([(l["text"], l["where"], l["why"]) for l in report.get("labels") or []]
            + [(s, "skills", detail.get(s, "not established by your own history")) for s in report.get("skills_removed") or []])
    for text, where, why in rows:
        key = frozenset(rq.distinct_roots(text)) or frozenset({text.lower()})
        entry = found.setdefault(key, {"text": text, "why": why, "where": []})
        if where not in entry["where"]:
            entry["where"].append(where)
    return list(found.values())


def notice_text(report: dict) -> dict:
    """The plain message and the list a candidate sees, or empty strings when nothing needs saying. Everything listed is a change, a line kept
    but not verified, or a role that could not be checked; none of it is ever presented as verified. A label left out in several places (the
    headline, a group label and the skills) is one item and one count."""
    restored, held = report.get("restored") or [], report.get("held") or []
    labels = _removed_labels(report)
    notes, roles = report.get("notes") or [], report.get("unverified_roles") or []
    changed, dropped = report.get("roles_changed") or [], report.get("roles_held") or []
    added, gaps, conflicts = report.get("roles_added") or [], report.get("date_gaps") or [], report.get("conflicts") or []
    changes = len(restored) + len(held) + len(labels)
    if not (changes or notes or roles or changed or dropped or added or gaps or conflicts):
        return {"count": 0, "message": "", "items": []}

    def places(where: list[str]) -> str:
        names = [{"headline": "headline", "skills group label": "skills group label", "skills": "skills"}.get(w, w) for w in where]
        return " and ".join(names) if len(names) < 3 else ", ".join(names[:-1]) + " and " + names[-1]

    items = ([{"text": r["before"], "change": ("now reads: " + r["after"]) if r["after"] else "left out (already said elsewhere)", "why": r["basis"]} for r in restored]
             + [{"text": h["text"], "change": "left out", "why": h["problem"]} for h in held]
             + [{"text": l["text"], "change": "left out of your " + places(l["where"]), "why": l["why"]} for l in labels]
             + [{"text": r["title"] + (" \u2014 " + r["subtitle"] if r["subtitle"] else ""), "change": "kept, not checked",
                 "why": "we could not match this role to your saved profile" + (f" (did you mean {r['nearest']}?)" if r["nearest"] else "") + ", so its lines are not verified"} for r in roles]
             + [{"text": n["text"], "change": "kept, not verified", "why": "wording that is not word for word in your entry (" + ", ".join(n["words"]) + ")"} for n in notes]
             + [{"text": c["before"], "change": "now reads: " + c["after"], "why": "the job title, employer, or dates did not match what you saved"} for c in changed]
             + [{"text": d["text"], "change": "left out", "why": "this job is not in your saved profile"} for d in dropped]
             + [{"text": a["text"], "change": "added from your profile", "why": "the draft left out this saved job"} for a in added]
             + [{"text": g["text"], "change": "start date only", "why": "no end date is saved; add it, or \u201cPresent\u201d if you still work there"} for g in gaps]
             + [{"text": c["text"], "change": "held until you clarify it", "why": f"you also answered No to \u201c{c['question']}\u201d"} for c in conflicts])
    parts = ["We checked your resume against what you wrote in each role."]
    if changes:
        noun = "statement" if changes == 1 else "statements"
        parts.append(f"{changes} {noun} {'was' if changes == 1 else 'were'} not in your own words for that role, so we "
                     f"{'put it back to your wording or left it out' if changes == 1 else 'put them back to your wording or left them out'}.")
        parts.append("To include something that is true, add it to that role in your profile and rebuild.")
    if roles:
        parts.append(f"{len(roles)} {'role' if len(roles) == 1 else 'roles'} could not be matched to your saved profile, so {'its' if len(roles) == 1 else 'their'} lines were kept but not checked. "
                     "Add or correct it in your profile and rebuild.")
    if notes:
        parts.append(f"{len(notes)} {'line was' if len(notes) == 1 else 'lines were'} kept with a word that is not in your entry; {'it is' if len(notes) == 1 else 'they are'} not verified.")
    if changed:
        parts.append(f"We corrected {len(changed)} job {'heading' if len(changed) == 1 else 'headings'} to match your saved profile.")
    if dropped:
        one = len(dropped) == 1
        parts.append(f"We left out {len(dropped)} {'job that is' if one else 'jobs that are'} not in your saved profile. "
                     f"If {'it is' if one else 'they are'} real, add {'it' if one else 'them'} to your profile and rebuild.")
    if added:
        parts.append(f"We added {len(added)} saved {'job' if len(added) == 1 else 'jobs'} that the draft had left out.")
    if gaps:
        parts.append(f"{len(gaps)} saved {'job has' if len(gaps) == 1 else 'jobs have'} no end date, so only the start date is shown.")
    if conflicts:
        one = len(conflicts) == 1
        parts.append(f"We held {len(conflicts)} {'statement' if one else 'statements'} out because {'it conflicts' if one else 'they conflict'} "
                     f"with a No answer you gave. If {'it is' if one else 'they are'} true, add {'it' if one else 'them'} to your profile and rebuild.")
    return {"count": len(items), "items": items, "message": " ".join(parts)}
