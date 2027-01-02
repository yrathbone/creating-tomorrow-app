"""(#728) A finished resume carries no praise the person never gave, such as "Known for clear, respectful communication" or
"comfortable in a fast-paced environment". Plain code, no AI.

Praise is a CLOSED LIST here: reputation ("known for"), how someone takes to work ("comfortable in", "thrives on"), traits
("dependable", "detail-oriented") and words that grade the work ("excellent", "accurately"). It stays only where one line of the
person's own says it too; a line with "not" or "never" says nothing for it. Praise worded another way is not recognised.

Only the praise is taken out where what is left still reads as a sentence; otherwise the whole sentence goes. Nothing is added
or reworded."""
from __future__ import annotations

import re
from typing import NamedTuple

from career import resume_quality as rq

NEGATED = re.compile(r"\b(?:not|never|cannot)\b|n['\u2019]t\b", re.I)

# words for the person, for their work, and for a quality that can stand in a list with another
_ROLE = (r"(?:cashier|clerk|worker|associate|assistant|employee|professional|specialist|representative|manager|supervisor|leader|aide|"
         r"technician|driver|server|cook|barista|volunteer|student|graduate|attendant|operator|stocker|teller|receptionist|coordinator|"
         r"administrator|custodian|janitor|cleaner|officer|teacher|tutor|caregiver|nurse|packer|picker|loader|mechanic|installer|painter|"
         r"carpenter|laborer|member|person|individual|candidate|communicator|listener|learner)s?")
_WORK = (r"(?:service|records?|work|care|support|communication|handling|counts?|counting|checking|entry|entries|documentation|reports?|"
         r"help|attention|manner|approach|attitude|demeanou?r|way|cleaning|filing|follow[- ]up|notes?)")
_TRAIT = (r"(?:friendly|kind|calm|caring|careful|reliable|dependable|helpful|courteous|polite|respectful|compassionate|empathetic|"
          r"attentive|cheerful|positive|punctual|thorough|detail[- ]oriented|hard[- ]?working|honest|flexible|patient|organi[sz]ed)")
# "patient" the quality, never the person being cared for ("patient referrals", "a patient")
_PATIENT = (r"(?:(?<=\bis )|(?<=\bam )|(?<=\bwas )|(?<=\bbe )|(?<=\bbeing )|(?<=\bvery )|(?<=\bhighly )|(?<=\balways )|(?<=\bremains ))patient|"
            r"patient(?=\s+with\s+(?:people|others|customers|visitors|children|kids|callers|guests|patients|residents|students|coworkers|"
            r"the public|everyone)\b|\s+%s\b|(?:\s*,\s*|\s+and\s+)%s\b)|%s(?:\s*,\s*|\s+and\s+)(?P<p>patient)" % (_ROLE, _TRAIT, _TRAIT))
# "Organized incoming files" is something they did; "highly organized" or "organized and calm" praises them
_ORGANIZED = (r"(?:(?<=\bhighly )|(?<=\bvery )|(?<=\bis ))organi[sz]ed|well[- ]organi[sz]ed|"
              r"organi[sz]ed(?=\s+%s\b|(?:\s*,\s*|\s+and\s+)%s\b)|%s(?:\s*,\s*|\s+and\s+)(?P<p>organi[sz]ed)" % (_ROLE, _TRAIT, _TRAIT))

# (what the resume says, what one line of the person's own must say; None = those same words)
# A describing word can be lifted out of a sentence and leave it whole.
_WORDS = (
    (r"dependable", r"\bdependab"), (r"reliable(?!\s+(?:transportation|transport|vehicle|car|ride|internet)\b)", r"\breliab"), (r"trustworthy", r"\btrustworth"), (r"hard[- ]?working", r"\bhard[- ]?work"),
    (r"(?<!\buser )(?<!\bfamily )(?<!\bkid )(?<!\bpet )friendly", r"\bfriendl"), (r"(?:customer|client|guest|people)[- ]friendly", None),
    (r"approachable", r"\bapproachab"), (r"personable", r"\bpersonab"),
    # "to calm upset customers" is what they did
    (r"(?<!\bto )(?<!\bcan )(?<!\bcould )(?<!\bwill )(?<!\bwould )(?<!\bhelp )(?<!\bhelps )(?<!\bhelped )calm"
     r"(?!\s+(?:down|upset|angry|frustrated|anxious|customers?|patients?|residents?|children|people|situations?)\b)", r"\bcalm"),
    (r"upbeat", r"\bupbeat"), (r"cheerful", r"\bcheer"), (r"enthusiastic", r"\benthusias"), (r"energetic", r"\benerget"),
    (r"(?:self[- ])?motivated", r"\bmotivat"), (r"dedicated(?!\s+to\b)", r"\bdedicat"), (r"committed(?!\s+to\b)", r"\bcommit"),
    (r"passionate(?!\s+about\b)", r"\bpassion"), (r"punctual", r"\bpunctual|\bon time\b"), (r"honest", r"\bhonest"),
    (r"diligent", r"\bdiligen"), (r"conscientious", r"\bconscientious"), (r"meticulous", r"\bmeticul"), (r"thorough", r"\bthorough"),
    (r"careful", r"\bcareful"), (r"accurate", r"\baccura"), (r"efficient", r"\beffici"), (r"proactive", r"\bproactiv"),
    (r"adaptable", r"\badapt"), (r"flexible(?!\s+(?:schedules?|scheduling|hours?|shifts?|availability|work)\b)", r"\bflexib"), (r"resourceful", r"\bresourceful"), (r"versatile", r"\bversatil"),
    (r"empathetic", r"\bempath"), (r"compassionate", r"\bcompassion"), (r"respectful", r"\brespect"), (r"courteous", r"\bcourte"),
    (r"polite", r"\bpolite"), (r"responsible(?!\s+for\b)", r"\bresponsib(?:le\b(?!\s+for)|ility)"), (r"attentive(?!\s+to\b)", r"\battentive"), (r"creative", r"\bcreativ"), (r"innovative", r"\binnovat"),
    (r"confident", r"\bconfiden(?:t|ce)\b"), (r"talented", r"\btalent"), (r"gifted", r"\bgifted"), (r"excellent", r"\bexcellen"),
    (r"exceptional", r"\bexceptional"), (r"superb", r"\bsuperb"), (r"stellar", r"\bstellar"), (r"impressive", r"\bimpressive"),
    (r"remarkable", r"\bremarkable"), (r"proven", r"\bproven\b"), (r"strong(?!\s+(?:points?|suits?|acids?|bases?)\b)", r"\bstrong"),
    (r"seasoned", r"\bseasoned"), (r"skilled(?!\s+(?:in|at|with|trades?|labou?r|nursing)\b)", r"\bskilled"), (r"top[- ]performing", None),
    (r"award[- ]winning", None),
    (r"outstanding(?!\s+(?:balances?|invoices?|payments?|orders?|accounts?|debts?|items?|tickets?|requests?|amounts?|fees?|claims?)\b)",
     r"\boutstanding"),
    (r"(?:great|good)(?=\s+(?:attention|communication|communicator|people|organi[sz]ational|interpersonal|eye|attitude|work ethic)\b)", None),
    (_ORGANIZED, r"\borgani[sz]"), (_PATIENT, r"\bpatien(?:ce|tly)\b|" + _PATIENT),
    (r"detail[- ](?:oriented|focused|minded)", r"\bdetail"),
    (r"(?:results|goal|mission|purpose)[- ]driven", None),
    # "customer service oriented" goes whole: lifting only "service oriented" would leave "customer"
    (r"(?:(?:customer|client|guest|member|patient)[- ])?(?:customer|client|service|team|people|results|goal|solutions?|safety|community)"
     r"[- ](?:focused|centric|centered|oriented|minded|conscious)", None),
)
# An adverb can be lifted from anywhere in a sentence.
_ADVERBS = (
    (r"accurately", r"\baccura"), (r"carefully", r"\bcareful"), (r"efficiently", r"\beffici"),
    (r"effectively(?!\s+(?:a|an|the)\b)", r"\beffective"),  # "effectively the lead" means "in effect"
    (r"successfully", r"\bsuccess"), (r"patiently", r"\bpatien(?:ce|tly)\b"), (r"calmly", r"\bcalm"), (r"cheerfully", r"\bcheer"),
    (r"diligently", r"\bdiligen"), (r"reliably", r"\breliab"), (r"meticulously", r"\bmeticul"), (r"thoroughly", r"\bthorough"),
    (r"confidently", r"\bconfiden(?:t|ce)"), (r"respectfully", r"\brespect"), (r"politely", r"\bpolite"), (r"courteously", r"\bcourte"),
    (r"seamlessly", r"\bseamless"), (r"expertly", r"\bexpert"), (r"skil(?:l)?fully", r"\bskil"), (r"proactively", r"\bproactiv"),
)
# Anything else takes its clause, or its sentence, with it.
_PHRASES = (
    (r"team[- ]players?", None), (r"hard workers?", r"\bhard[- ]?work"), (r"people person", None), (r"self[- ]starter", None), (r"go[- ]getter", None),
    (r"(?:natural|born) leader", None), (r"communicator", r"\bcommunicator"), (r"(?:good|great|attentive|active) listener", r"\blisten"),
    (r"(?:quick|fast) learner|quick to learn|learns? (?:new \w+ )?quickly", r"\b(?:quick|fast) learner|\bquick to learn|\blearn\w* .*quickly"),
    (r"attention to detail|eye for detail|attentive to detail", r"\bdetail"), (r"work ethic", r"\bwork ethic|\bhard[- ]?work"),
    (r"track record", None), (r"strong (?:points?|suits?)", None), (r"a natural (?:with|at)", None),
    (r"(?:great|good|excellent) with (?:people|customers|children|kids)", None),
    (r"(?:goes?|going|went) (?:above and beyond|the extra mile)", r"\b(?:above and beyond|extra mile)\b"),
    (r"(?:warm|welcoming|friendly|calm|positive|cheerful)(?: and (?:warm|welcoming|friendly|calm|positive|cheerful))? (?:presence|personality)",
     None),
    (r"(?<=with )(?:accuracy|precision)(?: and (?:care|speed|efficiency))?", r"\baccura|\bprecis"),
    (r"(?<=with )(?:great )?care(?: and (?:accuracy|precision|attention))?(?! of\b)", r"\bcareful|\bwith (?:great )?care\b"),
    (r"(?:positive|can[- ]do|friendly|professional|warm|calm|pleasant|respectful|courteous) (?:attitude|outlook|demeanou?r|manner)s?", None),
    (r"(?:clear|respectful|open|professional|effective) communication", r"\bcommunicat"),
    (r"patience", r"\bpatien(?:ce|t)\b"), (r"empathy", r"\bempath"), (r"compassion", r"\bcompassion"), (r"dedication", r"\bdedicat"),
    (r"enthusiasm", r"\benthusias"), (r"professionalism", r"\bprofessionalism"), (r"reliability", r"\breliab"),
    (r"dependability", r"\bdependab"), (r"(?<!data )integrity", r"\bintegrity"), (r"positivity", r"\bpositiv"), (r"warmth", r"\bwarm"),
    (r"kindness", r"\bkind"), (r"diligence", r"\bdiligen"), (r"punctuality", r"\bpunctual|\bon time\b"), (r"friendliness", r"\bfriendl"),
)
# "Communication and problem-solving skills" is one phrase; each soft skill it names needs the person's own word.
_SOFT = {
    r"communication": r"\bcommunicat", r"interpersonal": r"\binterpersonal", r"people": r"\bpeople (?:skills|person)",
    r"listening": r"\blisten", r"social": r"\bsocial skill", r"organi[sz]ational": r"\borgani[sz]", r"leadership": r"\blead",
    r"time[- ]management": r"\btime[- ]management", r"problem[- ]solving": r"\bproblem[- ]solv|\bsolv\w+ problems",
}
_PLAIN = {r"customer service": r"\bcustomer service", r"computer": r"\bcomputer", r"technical": r"\btechnical"}  # named beside a soft skill
_ANY_SKILL = "|".join([*_SOFT, *_PLAIN])
_JOINED = r"(?:\s*,\s*(?:and\s+)?|\s+(?:and|&)\s+)"
_SKILLS_PHRASE = re.compile(
    r"(?<![\w-])(?:(?:%s)%s)*(?:%s)(?:%s(?:%s))* (?:skills?|abilit(?:y|ies))(?![\w-])"
    % ("|".join(_PLAIN), _JOINED, "|".join(_SOFT), _JOINED, _ANY_SKILL), re.I)

# Reputation and how someone takes to work. The words that follow must be in the same line too: "known for accuracy" is not
# "known for baking".
_ABOUT = (
    (r"(?:known|recogni[sz]ed|praised|noted|admired|respected|appreciated|valued|commended|trusted)(?: (?:by|among|amongst) (?:\w+ ){1,3}?)? ?for",
     r"\b(?:known|recogni|prais|noted|admir|respect|appreciat|valued|commend|trusted)"),
    (r"reputation for", r"\breputation"), (r"(?:regarded|seen) as", r"\b(?:regarded|seen) as"),
    (r"comfortable (?:in|with|under|around|\w+ing)", r"\bcomfortabl"),
    (r"at ease (?:in|with|working|around|under)", r"\bat ease"), (r"thriv(?:es|ed|ing|e)(?: (?:in|on|under))?", r"\bthriv"),
    (r"enjoy(?:s|ed|ing)?", r"\benjoy"), (r"passionate about", r"\bpassion"), (r"(?:committed|dedicated) to", r"\b(?:commit|dedicat)"),
    (r"(?:eager|motivated) to", r"\b(?:eager|motivat)"), (r"(?:takes?|taking|took) pride in", r"\bpride\b"),
    (r"prides? (?:himself|herself|themselves|themself) on", r"\bpride"), (r"(?<=who )values?", r"\bvalu"),
    (r"cares? (?:deeply )?about", r"\bcares?\b"), (r"(?:adept|talented|gifted) (?:at|in)", r"\b(?:adept|talent|gifted)"),
)


class _Found(NamedTuple):
    start: int
    end: int
    kind: str  # "word" and "adverb" can be lifted out; "frame" takes its clause
    needs: tuple  # patterns the person's words must hold, each in one line of theirs
    about: bool  # the words that follow must be in that line too


def _compile(kind: str, table: tuple, about: bool = False) -> list:
    return [(kind, re.compile(r"(?<![\w-])(?:%s)(?![\w-])" % pattern, re.I), support, about) for pattern, support in table]


_PATTERNS = (_compile("word", _WORDS) + _compile("adverb", _ADVERBS) + _compile("frame", _PHRASES)
             + _compile("frame", _ABOUT, about=True))
# Where something happens names nothing about the person ("a busy environment" and "a busy kitchen" still differ in "busy").
_PLACE_ROOTS = rq.distinct_roots("environment environments setting settings atmosphere workplace situation situations")
_WORD = re.compile(r"[A-Za-z0-9']+(?:-[A-Za-z0-9']+)*")
_INTENSIFIER = re.compile(r"(?:\b(?:highly|very|exceptionally|extremely|truly|consistently)\s+)+$", re.I)
_LINKING = re.compile(r"\b(?:is|am|are|was|were|be|being|been|remains?|stays?|seems?|feels?)\s+$", re.I)
_ARTICLE_END = re.compile(r"\b(?:a|an|the)\s*$", re.I)
_JOIN_END = re.compile(r"(?:\s*(?:,|;|&|\band\b))+\s*$", re.I)
_JOIN_START = re.compile(r"^(?:\s*(?:,|;|&|\band\b))+\s*", re.I)
_ONLY_JOINS = re.compile(r"(?:\s|,|;|&|\band\b)+", re.I)
_TRAILING_GLUE = re.compile(r"(?:\s+(?:and|who|is|are|am|a|an|the|also|widely|well|highly|very))+\s*$", re.I)
_NOTHING_NEXT = re.compile(r"^\s*(?:[.!?]|$|(?:while|when|to|in|at|for|on|with|of|about|under)\b)", re.I)
_BOUNDARY = re.compile(r",|;|\s[\u2014\u2013-]\s|\s+(?:and|who|with)\b", re.I)
# the only words that may stand between a clause boundary and the praise that starts the clause
_GLUE = re.compile(r"^\s*(?:(?:is|am|are|being|has|have|a|an|the|highly|very|also|widely|well|brings?|bringing|offers?|offering|"
                   r"shows?|showing)(?:\s+|$))*$", re.I)
_NEVER_FIRST = {"and", "or", "but", "with", "of", "who", "to", "for", "in", "on", "at", "by", "is", "are", "as"}
_NEVER_LAST = _NEVER_FIRST | {"a", "an", "the", "known", "being", "whose", "which", "that", "not", "never", "his", "her", "their", "my",
                              "am", "was", "were", "be", "been", "has", "have", "had", "very", "so", "too", "more", "less", "than", "such",
                              "from", "about", "into", "while", "when", "where", "because", "if"}
_ENDS_WITH_ROLE = re.compile(r"\b%s$" % _ROLE, re.I)
_UNFINISHED = re.compile(r"\b(?:whose|which|that)\b", re.I)
_COMPARISON_END = re.compile(r"\b(?:than|enough)\b", re.I)
# a praise word that is part of a comparison cannot be lifted: "more accurately than others" must not become "more than others"
_DEGREE_BEFORE = re.compile(r"\b(?:more|less|most|least|so|too|how|such|equally|increasingly|rather|twice)\s+(?:[\w-]+\s*(?:,|\band\b)\s*)?$"
                            r"|\bas\s+$", re.I)
_COMPARED_AFTER = re.compile(r"^\s*(?:(?:and|,)\s*[\w-]+\s+)?(?:than|enough)\b|^\s*as\s+(?:any|anyone|others?|possible|usual|the|my|we)\b", re.I)
# A describing word comes out only from where its noun can stand without it. After any other word it may carry that word with it
# ("particularly friendly"), so the sentence is held instead.
_BARE_NOUN_CAN_FOLLOW = re.compile(
    r"(?:^|[.!?;:,\u2014\u2013(]|\b(?:a|an|the|this|that|these|those|my|his|her|their|our|each|every|some|all|with|of|for|in|on|at|to|by|from|"
    r"as|about|into|through|and|or|but|experienced|former|current|recent|veteran|bilingual|part-time|full-time|entry-level|has|have|had|"
    r"provid(?:e|es|ed|ing)|deliver(?:s|ed|ing)?|offer(?:s|ed|ing)?|give[sn]?|gave|bring(?:s|ing)?|brought|maintain(?:s|ed|ing)?|"
    r"keep(?:s|ing)?|kept|ensur(?:e|es|ed|ing)|show(?:s|ed|ing)?|demonstrat(?:e|es|ed|ing)|perform(?:s|ed|ing)?|creat(?:e|es|ed|ing)|"
    r"support(?:s|ed|ing)?|handl(?:e|es|ed|ing)|manag(?:e|es|ed|ing)|complet(?:e|es|ed|ing)|prepar(?:e|es|ed|ing)))\s*$", re.I)
# an adverb that something else modifies ("particularly accurately") stays with it
_MODIFIED = re.compile(r"\b(?:(?!(?:supply|family|assembly|reply)\b)\w+ly|quite|so|too|very|rather|pretty|super|somewhat|even|just|ever|"
                       r"most|more|less|least|such|how|real)\s+$", re.I)
# What may be left before a comma or "and" that a cut removes: a noun, so that "a warm, friendly welcome" never becomes "a warm"
_ENDS_WITH_NOUN = re.compile(r"(?<!\ba )(?<!\ban )(?<!\bthe )(?<!ly )\b(?:%s|%s|\w+(?:ing|tion|sion|ment|ance|ence|ity|ship|ness|er|or|s))$"
                             % (_ROLE, _WORK), re.I)
# ---- is a quality in one of the person's lines said of them, or of their work? "Recommended reliable printers" says it of printers
_SAID_OF_SELF = re.compile(r"\b(?:i am|i['\u2019]m|i was|i have been|i['\u2019]ve been|i remain|am|being|described(?: me)? as|known as|seen as|"
                           r"considered me|(?:praised|recognized|thanked) me for(?: being)?|praised for being|i)\s+"
                           r"(?:(?:an?|the|very|always|really|also|truly|highly)\s+)*(?:[\w-]+(?:\s*,\s*|\s+and\s+))*$", re.I)
_OPENS = re.compile(r"\s*(?:skill\s*:\s*)?(?:(?:very|highly|always|truly|am|was|being|a|an|known as|(?:known|recognized|praised|valued|appreciated) for)"
                    r"\s+)*(?:[\w-]+(?:\s*,\s*|\s+and\s+))*", re.I)
_NOTHING_ELSE = re.compile(r"\s*(?:$|[.,;!?)\u2014]|-\s|(?:and|with|under|in|when|while|to|for|at|on|about|around|of|by|toward|towards)\b|"
                           r"[- ]?(?:oriented|focused|minded)\b)", re.I)
_NAMES = re.compile(r"\s*(?:(?:,|\band\b)\s*[\w-]+\s*)*(?:[\w-]+\s+)?(?:%s|%s)\b" % (_ROLE, _WORK), re.I)
_QUALITY_GIVEN = re.compile(r"\b(?:showed|show|shows|demonstrated|demonstrate|demonstrates|displayed|brought|brings|bring|maintained|kept|with)"
                            r"\s+(?:(?:an?|great)\s+)?$", re.I)


def _said(own: list[str]) -> list[str]:
    """The person's own sentences that can speak for a quality: a sentence that says "not" or "never" cannot."""
    return [s for line in own or [] for s in rq._evidence_sentences(line) if not NEGATED.search(s)]


def _span(m: re.Match) -> tuple[int, int]:
    return m.span("p") if "p" in m.re.groupindex and m.group("p") else m.span()


def _found(text: str) -> list[_Found]:
    found = []
    for kind, pattern, support, about in _PATTERNS:
        for m in pattern.finditer(text):
            start, end = _span(m)
            same = re.escape(text[start:end].lower()).replace(r"\-", "[- ]").replace(r"\ ", "[- ]")
            found.append(_Found(start, end, kind, (support or rf"\b{same}\b",), about))
    for m in _SKILLS_PHRASE.finditer(text):
        named = tuple(need for skill, need in {**_SOFT, **_PLAIN}.items() if re.search(skill, m.group(0), re.I))
        found.append(_Found(m.start(), m.end(), "frame", named, False))
    found.sort(key=lambda f: (f.start, f.start - f.end))
    out: list[_Found] = []
    for f in found:
        if not (out and f.end <= out[-1].end):  # a word inside a longer phrase is that phrase
            out.append(f)
    return out


def _asserts(line: str, m: re.Match, about: bool) -> bool:
    """The quality at this match is said of the person or their work. A reputation or disposition (about) must be theirs outright."""
    start, end = _span(m)
    end += len(re.match(r"[\w'-]*", line[end:]).group(0))  # the rest of the word the pattern stopped in
    before, after = line[:start], line[end:]
    alone = bool(_NOTHING_ELSE.match(after))  # no noun of something else follows
    if _SAID_OF_SELF.search(before) or (alone and (_OPENS.fullmatch(before) or len(_WORD.findall(line)) <= 4)):
        return True
    if about:
        return False
    word = line[start:end].lower()
    how = word.endswith("ly") and word != "friendly"  # "entered data accurately": how they did it
    return how or bool(_NAMES.match(after)) or (alone and bool(_QUALITY_GIVEN.search(before)))


def _supported(text: str, found: _Found, said: list[str]) -> bool:
    about = rq.distinct_roots(re.split(r"[.;!?]", text[found.end:], maxsplit=1)[0]) - _PLACE_ROOTS if found.about else set()

    def says(line: str, need: str) -> bool:
        return about <= rq.distinct_roots(line) and any(_asserts(line, m, found.about) for m in re.finditer(need, line, re.I))

    return all(any(says(line, need) for line in said) for need in found.needs)


def _unsupported(text: str, said: list[str]) -> list[_Found]:
    return [f for f in _found(text) if not _supported(text, f, said)]


def _cut(text: str, found: list[_Found], first: int) -> str:
    """Drops the clause that the praise at found[first] begins, through the end of the sentence. "" when it begins no clause."""
    start = found[first].start
    for mark in reversed(list(_BOUNDARY.finditer(text, 0, start))):
        gap = text[mark.end():start]
        for other in reversed(found[:first]):  # more praise before it in the same clause goes with it
            if other.start >= mark.end():
                gap = gap[:other.start - mark.end()] + gap[other.end - mark.end():]
        if _GLUE.match(gap):
            head = text[:mark.start()].rstrip(" ,;:\u2014\u2013-")
            broken = _UNFINISHED.search(head) or _COMPARISON_END.search(text[mark.start():])  # "more quickly [... than others]"
            if mark.group().strip() in (",", "and") and not _starts_a_phrase(text, mark.end(), found):
                broken = broken or not _ENDS_WITH_NOUN.search(head)
            return "" if broken else head + "."
    if found[first].about:  # "Experienced cashier known for ..." needs no comma before it, when a job title stands before it
        head = _TRAILING_GLUE.sub("", text[:start]).rstrip(" ,;:\u2014\u2013-")
        return head + "." if _ENDS_WITH_ROLE.search(head) and not _UNFINISHED.search(head) else ""
    return ""


def _starts_a_phrase(text: str, at: int, found: list[_Found]) -> bool:
    """What follows `at` is a reputation, disposition or quality phrase of its own ("... and strong attention to detail")."""
    frame = next((f for f in found if f.kind == "frame" and f.start >= at), None)
    if frame is None:
        return False
    between = text[at:frame.start]
    for other in reversed(found):
        if other.start >= at and other.end <= frame.start:
            between = between[:other.start - at] + between[other.end - at:]
    return bool(_GLUE.match(between))


def _chains(text: str, found: list[_Found]) -> list[tuple[int, int, bool]]:
    """(start, end, describing) for each run of praise words that only commas or "and" separate: "reliable, friendly and calm" goes as one."""
    chains: list[tuple[int, int, bool]] = []
    for f in found:
        start = len(_INTENSIFIER.sub("", text[:f.start]))
        if chains and _ONLY_JOINS.fullmatch(text[chains[-1][1]:start]):
            chains[-1] = (chains[-1][0], f.end, chains[-1][2] or f.kind == "word")
        else:
            chains.append((start, f.end, f.kind == "word"))
    return chains


def _lift(text: str, found: list[_Found]) -> str:
    """Takes praise words out where they stand. "" when one of them cannot be lifted ("Dependable in handling cash")."""
    if any(f.kind == "frame" for f in found):
        return ""
    original = text
    for start, end, describing in reversed(_chains(text, found)):
        left, right = text[:start], text[end:]
        if _DEGREE_BEFORE.search(left) or _COMPARED_AFTER.match(right):
            return ""
        if describing and (_LINKING.search(left) or _NOTHING_NEXT.match(right) or not _BARE_NOUN_CAN_FOLLOW.search(left)):
            return ""
        if not describing and _MODIFIED.search(left):
            return ""
        after = _JOIN_START.match(right)
        before = _JOIN_END.search(left)
        if describing and after:  # the first or a middle word of a list
            right = right[after.end():]
        elif before:  # the last word of a list, or praise joined on to something else
            head = left[:before.start()]
            listed = any(other.end == len(head.rstrip()) for other in _found(head))
            listed = listed or (not describing and head.rstrip().lower().endswith("ly"))  # "quickly and accurately"
            lead = "and" not in before.group() and len(_WORD.findall(head)) <= 2  # "Experienced, detail-oriented cashier"
            if listed or lead or _NOTHING_NEXT.match(right):
                left = head
            elif describing:  # "cash handling and friendly service": lifting would leave the join behind
                return ""
        if not left.strip() or _ARTICLE_END.search(left):
            right = _JOIN_START.sub("", right)
        text = re.sub(r"\s+(?=[,;.!?])", "", f"{left.rstrip()} {right.lstrip()}".strip())
    for article in reversed(list(re.finditer(r"\b(an?)\s+([A-Za-z]+)", text, re.I))):
        if article.group(0).lower() not in original.lower():  # "an excellent cashier" leaves "a cashier"
            word = "an" if article.group(2)[0].lower() in "aeiou" else "a"
            word = word.capitalize() if article.group(1)[0].isupper() else word
            text = text[:article.start(1)] + word + text[article.end(1):]
    return text[:1].upper() + text[1:] if original[:1].isupper() else text


def _reads_well(text: str) -> bool:
    words = [w.lower() for w in _WORD.findall(text)]
    said = [w for w in words if w not in ("a", "an", "the")]
    return len(said) >= 2 and words[0] not in _NEVER_FIRST and words[-1] not in _NEVER_LAST


def _plain(text: str) -> str:
    return " ".join(_WORD.findall(text.lower()))


def _their_sentences(own: list[str]) -> set[str]:
    return {_plain(s) for line in own or [] for s in rq._evidence_sentences(line)}


def unsupported(text: str, own: list[str]) -> str:
    """The first praise in `text` that the person's own words do not say, or "". A sentence of theirs, word for word, has none."""
    said, theirs = _said(own), _their_sentences(own)
    for sentence in rq._SENTENCE_SPLIT.split(text.strip()):
        found = [] if _plain(sentence) in theirs else _unsupported(sentence, said)
        if found:
            return sentence[found[0].start:found[0].end]
    return ""


def without_praise(sentence: str, own: list[str]) -> tuple[str, str]:
    """(what may print, the praise found). The sentence itself and "" when there is none; "" to print when nothing sensible is left."""
    said = _said(own)
    found = [] if _plain(sentence) in _their_sentences(own) else _unsupported(sentence, said)
    if not found:
        return sentence, ""
    praised = sentence[found[0].start:found[0].end]
    if NEGATED.search(sentence):  # what is left of "who is not comfortable with" would say something else
        return "", praised
    tries = []
    frame = next((i for i, f in enumerate(found) if f.kind == "frame"), None)
    if frame is None:
        tries.append(_lift(sentence, found))
    else:  # the clause with the reputation or disposition goes first, then any praise word left before it
        cut = _cut(sentence, found, frame)
        if cut:
            rest = _unsupported(cut, said)
            tries.append(_lift(cut, rest) if rest else cut)
    tries.append(_cut(sentence, found, 0))
    for text in tries:
        if text and _reads_well(text) and not _unsupported(text, said):
            return text, praised
    return "", praised
