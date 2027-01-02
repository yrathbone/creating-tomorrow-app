"""A resume claims no bigger part in the work than the member's own words do (#732). No AI, plain code.

Supporting does not become managing, coaching does not become leading, helping does not become doing it, studying or being trained does not become
doing it, and working at a bank does not become selling to banks. A statement is compared with the member's own words: job titles and descriptions, saved service, saved skills, confirmed facts,
picked terms and interview answers. An employer's or school's name, a course, another person's job and what follows "not" or "never" back nothing.

Two checks, both on closed word lists:
  kinds of claim  leading or supervising, managing, teaching, selling, negotiating, owning, and broad reach ("global", "strategic"). The member's
                  own words must make the same kind of claim, in the same job when the statement names something that job is about.
  helping dropped a past-tense action ("planned", "counted") that their own words have only as helping ("Helped plan", "Assisted with counts").

Limits: only these words are checked. "Ran the desk", "drove results" or "expert in" are not, and words are compared, not meaning.
"""
import re
from bisect import bisect_left, bisect_right

from career import resume_quality as rq

# A position ("head chef", "department head") is more than having led something once, so it is its own kind of claim.
_HEADS = (r"head of|head\s+(?:chef|cook|teacher|cashier|nurse|coach|server|waiter|waitress|lifeguard|custodian|housekeeper|bartender|barista|"
          r"baker|butcher|gardener|groundskeeper|mechanic|technician|clerk|teller|receptionist|janitor|guard|counselor|instructor|trainer|librarian)|"
          r"(?:department|team|shift|floor|section|unit|program|project)[- ]head")
# A claim of each kind. Only these words make one.
_KINDS = {
    "lead": r"led|^lead|(?<=\band )lead|"  # "Lead morning huddles" (lead paint and sales leads are blanked out below)
            r"lead(?=\s+(?:a|an|the|our|my|daily|weekly)\b)|leads(?=\s+(?:a|an|the|our)\b)|(?<=\bto )lead|(?:team|shift|crew|group)[- ]leads?|"
            r"leader(?:s|ship)?|leading(?!\s+to\b)|supervis\w+|headed|heading up|chaired|captain(?:ed)?",
    "head": _HEADS,
    "manage": r"manag(?:e|es|ed|ing|er|ers|erial|ement)|oversee\w*|oversaw|oversight|direct(?:ed|ing|or|ors|orship)|in charge of|spearhead\w*",
    "teach": r"trained(?=\s+(?:new|newly|other|incoming|seasonal|fellow|junior|temporary|part[- ]time|the|our|my|\d+|two|three|four|five|six|several|all|"
             r"staff|team|teachers|users|customers|employees|hires|associates|"
             r"volunteers|others|students|colleagues|peers|aides|tellers|cashiers|interns|trainees|members)\b)|"
             r"(?:training|trains?)(?=\s+(?:new|the|our|staff|team|employees|hires|associates|volunteers|others|students)\b)|"
             r"trainers?|coach(?:es|ed|ing)?|mentor\w*|taught|teach(?:es|ing|ers?)?|tutor\w*|instruct(?:ed|ing|s|ors?)?|lecturer|professor",
    "sell": r"sell(?:s|ing|ers?)?|sold|sales?|upsell\w*|upsold|cross[- ]?sell\w*|cross[- ]?sold|business development|account executive",
    "negotiate": r"negotiat\w+",
    "own": r"owned|owner|ownership|founded|founder|co-founder",
    "reach": r"global(?:ly)?|international(?:ly)?|worldwide|multinational|nationwide|enterprise(?:[- ]wide)?|large[- ]scale|"
             r"(?:senior|executive)[- ]level|strategic(?:ally)?",
}
_KIND_RES = {kind: re.compile(rf"\b(?:{words})\b", re.I) for kind, words in _KINDS.items()}
_TRAINEES = r"(?:staff|employee|new[- ]hire|new[- ]employee|team|volunteer|user|customer|client|peer|crew|trainee|intern|associate|member|personnel)s?"
# "Staff training" is training others only where the words say they gave it: received or arranged training is not.
_GAVE_TRAINING = re.compile(
    rf"\b(?:experienced?\s+(?:in|with)|skilled\s+in|responsible\s+for|in\s+charge\s+of|led|ran|delivered|conducted|provided|gave|handled)\s+"
    rf"(?:(?:all|the|our|weekly|monthly|new|daily|initial)\s+)*{_TRAINEES}[- ]training\b|\b{_TRAINEES}[- ]training\s+experience\b|"
    r"\b(?:ran|delivered|conducted|provided|gave|led)\s+(?:(?:all|the|our|weekly|monthly|new|daily|initial)\s+)*training\s+(?:on|in|for|to)\b", re.I)
# A saved skill is the member's own name for what they can do: "Staff training", "Classroom instruction", "Art direction".
_TAUGHT_SKILL = re.compile(rf"\s*(?:(?:{_TRAINEES})[- ])?training(?:\s+(?:and|&)\s+development)?\s*|"
                           r"\s*(?!(?:following|taking|accepting|receiving)\b)(?:[\w-]+\s+){0,2}instruction\s*", re.I)
_DIRECTED_SKILL = re.compile(r"\s*(?!(?:following|taking|accepting|receiving)\b)(?:[\w-]+\s+){0,2}direction\s*", re.I)
_KIND_WORDS = re.compile("|".join(p.pattern for p in _KIND_RES.values()), re.I)
# Phrases that hold one of those words and claim nothing of the kind.
_NOT_CLAIMS = re.compile(r"\b(?:time|self|stress|anger)[- ]management\b|\bmanaged to\b|"
                         r"\bmanag(?:e|es|ed|ing)\s+(?:(?:a|an|the|my|their|his|her|own|multiple|competing|busy|heavy|high|daily)\s+)*"
                         r"(?:time|workload|priorities|deadlines|stress|expectations)\b|\bpoint[- ]of[- ]sales?\b|\bsales tax\b|\b(?:for|on) sale\b|"
                         r"\b(?:family|locally|privately|employee|veteran)[- ]owned\b|\bself[- ]directed\b|\b(?:a|an|the)\s+leading\b|"
                         r"\b(?:industry|market|world)[- ]leading\b|\bnot only\b|(?-i:\bLED\b)|"
                         r"\bled\s+(?:lights?|bulbs?|lamps?|fixtures?|signs?|displays?|strips?|screens?|panels?)\b|"
                         r"\bsales\s+(?:receipts?|reports?|records?|data|invoices?|slips?|paperwork|orders?)\b|"
                         r"\blead[- ](?:generation|gen|paint|time|abatement|acid|pipes?|qualification|development)\b|\bhead[- ](?:start|office|count)\b|"
                         r"\b(?:[\w]+[- ])?management\s+(?:system|software|app|application|tool|platform|portal|database)s?\b", re.I)  # a tool's name
# Words that say the person helped, watched or was learning. A claim word after one of them in the same clause is not their own act.
# "Help desk", "assisted living", "remote learning", "supporting documents" and "under pressure" say none of that.
_HELPING = re.compile(r"\b(?:assist(?:s|ed|ing)?(?!\s+living)|help(?:s|ed|ing)?(?!\s*(?:desk|line))|"
                      r"support(?:ed|ing)(?!\s+(?:documents?|materials?|files?|paperwork|evidence|records?))|"
                      r"supports?(?=\s+(?:(?:the|a|an|our)\b|\w+\s+(?:leadership|management)\b))|"
                      r"shadow(?:s|ed|ing)?|observ(?:e|es|ed|ing)|contribut(?:e|es|ed|ing)|participat(?:e|es|ed|ing)|report(?:s|ed|ing)? to|"
                      r"alongside|worked under(?!\s+(?:[\w-]+\s+)?(?:pressure|deadlines?|time|conditions))|under\s+(?:(?:the|a|an|our|my|close|direct|general|store|shift|team|senior)\s+)*"
                      r"(?:supervision|direction|guidance|manager|supervisor|lead)\w*|learn(?:s|ed|ing|t)?\s+(?:to|how)|aspir\w+|seek(?:s|ing)?|"
                      r"interested in|eager to|ready to|preparing to|want(?:s|ing)? to|hop(?:e|es|ed|ing) to|wish(?:es|ed|ing)? to|would like to|aim(?:s|ed|ing)? to|"
                      r"appl(?:y|ies|ied|ying) to (?:be|become)|^plan(?:s|ning)? to(?= (?:lead|manage|supervise|head|become)\b)|trained to|in support of|"
                      r"passionate about|excited (?:about|to)|keen (?:to|on)|looking to)\b", re.I)
_COACHING = re.compile(r"\b(?:coach|train|mentor)\w*", re.I)  # showing others how is not leading or managing them
# Someone else's job named in a sentence ("assisted the store manager", "reported to management") is not the person's own.
_PERSON_NOUN = re.compile(rf"(?:manager|supervisor|director|leader|owner|founder)s?|(?:team|shift|crew|group)[- ]leads?|{_HEADS}|"
                          r"teachers|tutors|trainers|mentors", re.I)
_REFERRED = re.compile(rf"{_PERSON_NOUN.pattern}|teacher|tutor|trainer|mentor|coach(?:es)?", re.I)
# "the manager", "a supervisor", "each teacher" is someone else, unless the word before says it is the person ("as a supervisor").
_SOMEONE = re.compile(r"\b(\w+)\s+(?:the|a|an|our|their|each|every|my)\s+(?:[\w-]+\s+){0,2}$", re.I)
_MYSELF = frozenset("as was am is be been being became become remained and or but now currently also then later temporarily acting often usually "
                    "sometimes only just i".split())
_ABSTRACT_NOUN = re.compile(r"management|leadership|supervision|oversight|direction", re.I)
_UNIT = r"(?:(?:senior|store|shift|team|department|general|branch|office|floor|shop|restaurant|operations|kitchen)\s+)*"
_LISTED = r"(?:[\w-]+\s+and\s+(?:(?:the|a|an|our)\s+)?)?"  # "with the manager and director" names two other people
_ANOTHERS = re.compile(rf"\b(?:for|to|by|from|under|alongside|with)\s+(?:(?:the|a|an|our|their|my|its)\s+)?{_LISTED}{_UNIT}$|"
                       rf"\bof\s+(?:the|our|their|a|an)\s+{_LISTED}{_UNIT}$", re.I)
_ABSTRACT_ELSEWHERE = re.compile(r"\b(?:(?:to|under|from|by)\s+(?:the\s+)?|(?:with|for|of)\s+(?:the|our|a|an)\s+)(?:(?:senior|store|executive|upper)\s+)*$", re.I)
_BECAME = re.compile(r"\b(?:promoted|appointed|elevated|advanced|moved(?:\s+up)?|worked(?:\s+(?:my|her|his|their))?(?:\s+way)?\s+up|rose|stepped\s+up|"
                     r"selected|chosen|named|became)\s+(?:(?:to|as|for)\s+)?(?:(?:the|a|an)\s+)?(?:[\w-]+\s+){0,2}$|"
                     r"\bmade\s+(?:(?:the|a|an)\s+)?(?:(?:shift|team|crew|store|floor|assistant)\s+)?$", re.I)
_ANOTHER_WHO = re.compile(r"\b(?:for|to|by|from|under|alongside|with|of)\s+(?:(?:the|a|an|our|their|my)\s+)?(?:\w+\s+)?"
                          r"(?:manager|supervisor|director|leader|owner|boss|team)s?\s+(?:who|that|which)\s+(?:\w+\s+)?$", re.I)
_NEGATED = re.compile(r"\b(?:not|never|cannot)\b|n['\u2019]t\b", re.I)
# A claim word that belongs to a qualification ("leadership course", "degree in management", "studied sales") says what was studied. Work done
# during study ("Led a team during my degree program") is still work.
_NOT_IN_A_NAME = r"(?!(?:a|an|the|my|our|their|during|while|in|for|at|with|to|of|on|as)\b)[\w'\u2019&-]+"
_NAMES_A_COURSE = re.compile(rf"^(?:\s+{_NOT_IN_A_NAME}){{0,3}}\s+(?:course|coursework|certificates?|certifications?|degree|diploma|class(?:es)?|"
                             r"workshop|seminar|graduate)\b", re.I)
_NAMES_A_PROGRAM = re.compile(rf"^(?:\s+{_NOT_IN_A_NAME}){{0,3}}\s+program\b", re.I)  # a course only after "completed", "attended", ...
_ENROLLED = re.compile(r"\b(?:completed|attended|took|finished|enrolled)\b", re.I)
_STUDIED = re.compile(r"\b(?:(?:course(?:work)?|certificates?|certifications?|degree|diploma|class(?:es)?|workshop|seminar|graduate|"
                      r"bachelor(?:['\u2019]s)?|master['\u2019]s|associate['\u2019]s)\s+(?:in|on|of)|studied|studying|majored\s+in)\s+"
                      r"(?:(?!(?:a|an|the|my|our|their|while|during|at|for|to)\b)[\w'\u2019&-]+\s+){0,3}$", re.I)
_VERB_FORMS = frozenset("led lead leads managed manage manages taught teach teaches coached coach coaches trained train trains sold sell sells "
                        "supervised mentored negotiated headed chaired captained oversaw oversee directed spearheaded founded owned instructed "
                        "upsold".split())  # "Led classes" is work; "leadership classes" is a course
# A clause that only reports finishing a course: nothing in it is something they did on a job.
_STUDY = re.compile(r"\b(?:completed|attended|took|taken|finished|studied|studying|enrolled)\b[^.;]{0,60}"
                    r"\b(?:course|class(?:es)?|workshop|seminar|program|degree|diploma|certificate|certification)\b", re.I)
# Words that may stand between a receiving verb and what was received ("completed the annual ..."). A preposition or "and" ends that:
# "received recognition for leadership" received recognition.
_BETWEEN = r"(?:(?!(?:for|of|in|on|to|with|from|about|by|and|or|as)\b)[\w'\u2019-]+\s+)"
# What follows these names what was studied, read about, shown or hoped for, not what the person did: "studied how to manage a team",
# "learned about team leadership". "Studied at night, ..." says when, not what.
_TOPIC = re.compile(
    r"\b(?:(?:studied|studying|majored in)(?!\s+(?:at|online|part|full|in the|on|evenings?|nights?|mornings?|weekends?)\b)|"
    r"learn(?:s|ed|ing|t)? (?:about|the basics of)|read(?:s|ing)? (?:about|up on)|(?:took|taking|takes) notes on|discuss(?:es|ed|ing)? (?:how|ways|what)|"
    r"(?:paper|essay|thesis|report|article|presentation|project|case study) (?:on|about)|in training to|"
    r"(?:was|were|been|being|got) (?:taught|shown|coached|mentored) (?:how )?to|(?:taught|trained|coached|mentored|showed) me (?:how )?to|"
    r"how to|ways to|what it takes to|"
    rf"(?:attended|completed|received|took|had|got|underwent|undergoing) {_BETWEEN}{{0,2}}?(?:training|instruction|orientation|coaching|mentoring|sessions?) (?:on|in|about)|"
    r"(?:^|(?:was|were|been|being|got|am|is|fully|formally|also) |cross-)trained (?:on|in)|"
    r"(?:practic(?:e|es|ed|ing)|role[- ]?play(?:s|ed|ing)?)(?= (?:leading|managing|supervising|teaching|selling|negotiating)\b))\b", re.I)
# Where that stops and the person's own activity starts again: "... while leading the shift", "... and leading the closing shift", "the team I led".
_ACTIVITY = r"(?=\w+ing (?:the|our|my|a team of|\d+|two|three|four|five|six|seven|eight|nine|ten)\b)"
_TOPIC_ENDS = re.compile(rf"\b(?:while|whilst|when|during|then|but)\b|(?-i:\bI\b)|(?:,\s*|\band\s+){_ACTIVITY}", re.I)
# "Completed management training", "received leadership training": training they had. "Delivered staff training" is not this.
_RECEIVED = re.compile(rf"\b(?:completed|attended|took|finished|enrolled(?:\s+in)?|received|had|got|underwent|undergoing)\s+{_BETWEEN}{{0,3}}$", re.I)
# the rest of a training's name, such as "skills training" or "and service training", never an award or duty that only stands near one
_PART = (r"(?!(?:a|an|the|my|our|their|during|while|in|for|at|with|to|of|on|as|and|or|after|before|until|when|since|awards?|roles?|position|duties|"
         r"reports?|recognition|bonus|prize|goals?|targets?|logs?|records?)\b)[\w'\u2019&-]+")
_NAMES_TRAINING = re.compile(rf"^(?:\s+{_PART})?(?:\s+(?:and|&)\s+{_PART})?(?:\s+{_PART}){{0,2}}\s+(?:training|orientation)\b"
                             r"(?!\s+(?:duties|responsibilit|logs?|records?|materials?|room|team))", re.I)
# "The manager led the team", "my supervisor managed it": the sentence is about someone else. "As a team lead trained ..." is the person.
_THEIR_DEED = re.compile(
    r"(?:\b([\w'\u2019-]+)\s+|^\s*)(?:the|a|an|our|their|my|his|her|each|every)\s+(?:(?!(?:and|or)\b)[\w'\u2019-]+\s+){0,2}?"
    r"(?:manager|supervisor|director|owner|boss|leader|lead|teacher|trainer|coach|mentor|chef|captain|sergeant|principal|foreman)s?\s+"
    r"(?:(?:also|then|always|usually|often|personally|had|has|have|was|is)\s+){0,2}$", re.I)
# "A team lead trained new staff": a position that opens the sentence and is followed by what it did, and to whom or what, is the one who did it.
# "A supervisor dedicated to service" describes the person.
_AS_SUBJECT = re.compile(r"^\s*(?:the|a|an|our|their|my|his|her|each|every)\s+(?:(?!(?:and|or)\b)[\w'\u2019-]+\s+){0,2}$", re.I)
_THEN_DID = re.compile(r"\s+(?:(?:also|then|always|usually|often|personally|had|has|have)\s+){0,2}(?:\w{3,}ed|led|ran|sold|taught|took|made|built|wrote|kept|held|"
                       r"drove|spoke|chose|found|sent|set|gave|oversaw|leads|manages|oversees|supervises|trains|teaches)\b"
                       r"(?=\s+(?:the|a|an|our|their|my|his|her|new|all|each|every|me|us|them|staff|training|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b)|"
                       r"\s+(?:was|is)\s+(?:in\s+charge|responsible)\b", re.I)
_AS_MYSELF = frozenset("as was am be been being became become acting".split())
_GOT_IT = re.compile(rf"\b(?:received|got|underwent|undergoing|attended)\s+{_BETWEEN}{{0,2}}$", re.I)  # "received coaching"
_LESSONS = frozenset("coaching mentoring tutoring training".split())
# "ran staff training", "ran training on safety": one claim of several words, whose first word is what was done. Who did it is checked on that word.
_TRAINING_VERBS = frozenset("ran delivered conducted provided gave led handled".split())
# "Ran training on ..." names training the member gave only where nobody else is named as doing it: the line starts with it, or says "I".
_BY_THE_MEMBER = re.compile(r"(?:^|[,:;(\u2013\u2014-]|\b(?:i|also|and|then|personally|regularly|often|frequently|weekly|monthly|daily|successfully)\b)"
                            r"\s*(?:(?:have|had)\s+)?$|^\s*as\s+(?:a|an|the)\s+(?:[\w-]+\s+){0,3}$", re.I)
_DEEDS = _VERB_FORMS | frozenset("supervises oversees mentors directs negotiates".split())
# "Head Chef Assistant", "Team Lead Support", "Captain Aide": the title names the position the person served. A trainee was learning it.
_ROLE_NOUN = (r"(?:chef|cook|teacher|cashier|nurse|coach|server|waiter|waitress|lifeguard|custodian|housekeeper|bartender|barista|baker|butcher|"
              r"gardener|groundskeeper|mechanic|technician|clerk|teller|receptionist|janitor|guard|counselor|instructor|trainer|librarian|hand|"
              r"officer|executive)")
_POSITION = re.compile(rf"(?:team|shift|crew|group)[- ]leads?|leads?|leader|manager|supervisor|director|owner|chief|captain|foreman|forewoman|"
                       rf"sergeant|corporal|lieutenant|petty officer|head(?:\s+{_ROLE_NOUN})?|"
                       r"(?:department|team|shift|floor|section|unit|program|project)[- ]head", re.I)
_HELPER_NEXT = re.compile(r"\s+(?:assistant|aide|helper|secretary|support|trainee|intern|apprentice)s?\b", re.I)
_HELPS_IT = re.compile(rf"(?:\s+{_ROLE_NOUN})?\s+(?:assistant|aide|helper|secretary|support|trainee|intern|apprentice)\b"
                       r"(?=\s*(?:$|[,;.!?/|()\[\]\u2013\u2014-]|(?:to|for|in|at|of|with|who|that|and)\b))|"
                       rf"(?:\s+{_ROLE_NOUN})?[\s-]+in[\s-]+training\b|\s*[(\-\u2013\u2014]\s*(?:trainee|apprentice)\b", re.I)
_LEARNS_IT = re.compile(r"(?<!from )\b(?:trainee|apprentice)\s+(?:(?!to\b)[\w-]+\s+){0,2}$", re.I)
# Managing or overseeing people (or a shift or floor) is leading them, and the reverse; managing a thing is not.
_MANAGES_PEOPLE = re.compile(
    r"\b(?:manag(?:e|es|ed|ing)|oversee\w*|oversaw|direct(?:ed|ing))\s+(?:and\s+\w+(?:ed|ing)\s+)?"
    r"(?:(?:a|an|the|our|my|\d+|two|three|four|five|six|seven|eight|nine|ten|twelve|new|closing|opening|evening|morning|night|weekend)\s+){0,2}"
    r"(?:team|staff|employees|crew|people|volunteers|interns|trainees|hires|workers|agents|tellers|cashiers|clerks|servers|cooks|drivers|"
    r"associates|aides|representatives|shifts?|floor|baristas|housekeepers|soldiers|sailors|marines|airmen|recruits|technicians|custodians|"
    r"cleaners|stockers|packers|loaders|dishwashers|bussers|hosts|hostesses|greeters|lifeguards|counselors|tutors|assistants|operators|"
    r"mechanics|installers|guards|movers|porters|attendants|nurses|cnas|caregivers|teachers|instructors|laborers|apprentices)\b"
    r"(?!['\u2019]s|\s+(?:records?|calendar|schedules?|inbox|files?|accounts?|data|paperwork|requests?|budgets?|reports?|plans?))|"
    r"\b(?:team|staff|crew|people|employee|volunteer|personnel|workforce)s?\s+manag\w+", re.I)
_LEADING_TITLE = re.compile(r"\b(?:lead|head|chief|foreman|forewoman|captain|sergeant|corporal|lieutenant|petty officer)\b", re.I)
# A title can name a position that is not the person's: "Assistant to the Head of Operations", "Aide to Head Chef", "Head Chef's Assistant".
# "Cashier to Shift Lead" is the person moving up, so a bare "to" or "for" counts only after a word such as "assistant".
_SERVING = re.compile(rf"(?:\b(?:under|alongside)\s+{_UNIT}|\b(?:assisting|helping)\s+(?:the\s+)?(?:[\w-]+\s+){{0,2}}|(?:^\s*support|(?<!from )\b(?:assistant|aide|helper|secretary|liaison|advis[eo]r|deputy|reporting|pa|ea))"
                      r"\s+(?:to|for)\s+(?:(?:the|a|an|our|their|my)\s+)?(?:[\w-]+\s+){0,4})$", re.I)
_THEIR_OWN = re.compile(r"(?:\s+(?:chef|cook|teacher|nurse|coach|executive|officer|instructor))?['\u2019]s\b", re.I)  # "Head Chef's"
_SOLO_MANAGER = re.compile(r"\b(?:account|case|product|project|program|relationship|portfolio|social media|content|community|brand|data|database|"
                           r"knowledge|wealth|property)\s+managers?\b", re.I)  # a manager who need not lead anyone
_PLAIN_WORDS = frozenset(rq.distinct_roots("reliable hardworking former effective organized detail oriented friendly energetic capable motivated dedicated"))
_TEACHING_TITLE = re.compile(r"(?<!student )(?<!assistant )\b(?:teacher|instructor|professor|lecturer)\b(?!['\u2019]?s?\s+(?:aide|assistant))", re.I)
_CLASSROOM = re.compile(r"\bclassroom management\b", re.I)  # part of a teaching job, as the title says
_PAST_VERBS = r"(?:\w{3,}ed|led|oversaw|ran|sold|made|built|wrote|taught|took|kept|held|drove|spoke|chose|found|sent|set)"
_CLAUSES = re.compile(rf"[.;!?\n]+|(?:,\s*|\s+)(?:and|then|while|but)\s+(?={_PAST_VERBS}\b)|,\s+(?={_PAST_VERBS}\b)", re.I)
# "Help customers and train new cashiers": the helping was for the customers, so what follows is the person's own.
_HELPED_PEOPLE = re.compile(
    r"(\b(?:help|helps|helped|helping|assist|assists|assisted|assisting|support|supports|supported|supporting) (?:[\w-]+ ){0,2}?"
    r"(?:customers|guests|patients|residents|students|visitors|clients|shoppers|families|children|tenants|passengers|callers|people|members))"
    r" ?(?:,|\band\b) (?=(?:\w+ing|\w+ed|train|manage|lead|supervise|teach|sell|drive|cook|clean|close|open|stock|run|handle|take|make|keep|"
    r"schedule|order|coach|mentor|direct|oversee|count|greet|serve|pack|load)\b)", re.I)


def _spaced(text: str) -> str:
    """The text the clauses are cut from."""
    return _HELPED_PEOPLE.sub(r"\1. ", re.sub(r"[^\S\n]+", " ", str(text or "")))  # one space: the split stays fast on odd input


def _cut(spaced: str) -> list[str]:
    return [clause.strip() for clause in _CLAUSES.split(spaced) if clause.strip()]


def _clauses(text: str) -> list[str]:
    return _cut(_spaced(text))


def _someone_elses_title(clause: str, found) -> bool:
    """A lead or head word in a job title that belongs to another person's position, by the other-person rules a sentence gets."""
    before, after = clause[: found.start()], clause[found.end():]
    if _THEIR_OWN.match(after):
        return True
    if _BECAME.search(before):
        return False
    someone = _SOMEONE.search(before)
    return bool((someone and someone.group(1).lower() not in _MYSELF) or _SERVING.search(before))


def _plain(clause: str) -> str:
    return " ".join(clause.lower().split()).strip(" .,;:!?-")


def _helps_or_learns(clause: str, found) -> bool:
    """A position word the person held only as its helper or while learning it: "Team Lead Assistant", "Trainee Manager"."""
    if found.group(0).lower() in ("lead", "leads", "head") and not clause[: found.start()].strip() and _HELPER_NEXT.match(clause, found.end()):
        return False  # "Lead Assistant" and "Head Aide" lead the others; "Lead support for the rollout" is the verb
    return bool(_POSITION.fullmatch(found.group(0))
                and (_HELPS_IT.match(clause, found.end()) or _LEARNS_IT.search(clause[max(0, found.start() - 120): found.start()])))


def _topics(clause: str) -> list[tuple[int, int]]:
    """Each stretch of the clause that names what was studied, read about or hoped for, not what was done: (start, stop), in order."""
    ends = [end.start() for end in _TOPIC_ENDS.finditer(clause)]
    spans = []
    for topic in _TOPIC.finditer(clause):
        at = bisect_left(ends, topic.end())
        spans.append((topic.end(), ends[at] if at < len(ends) else len(clause)))
    return spans


def _in_a_topic(spans: list[tuple[int, int]], at: int) -> bool:
    last = bisect_right(spans, (at, float("inf"))) - 1  # stops never run backwards, so the last stretch begun is the one that can hold it
    return last >= 0 and at < spans[last][1]


def _done_by_or_to_another(clause: str, found) -> bool:
    """Someone else is the one who did it ("my manager led"), or it was done to the person ("taught me")."""
    word, before, after = found.group(0).lower(), clause[: found.start()], clause[found.end():]
    before = before[-160:] if len(before) > 160 else before  # only the few words right before can name who did it
    if _REFERRED.fullmatch(word) and _AS_SUBJECT.match(before) and _THEN_DID.match(after):
        return True
    if word in _LESSONS and _GOT_IT.search(before):
        return True
    verb, _, rest = word.partition(" ")
    if verb in _TRAINING_VERBS and "training" in rest:
        if rest.endswith((" on", " in", " for", " to")) and not _BY_THE_MEMBER.search(before):
            return True
    elif word not in _DEEDS and word != "in charge of":
        return False
    if re.match(r"\s+me\b", after):
        return True
    other = _THEIR_DEED.search(before)
    return bool(other and (other.group(1) or "").lower() not in _AS_MYSELF)


# What a claim is about: the words right before it ("client portfolio management") and after it ("selling to banks").
_BEFORE_STOP = frozenset("with who as a an the in of to for and or is are was were be bring brings bringing experienced strong proven skilled "
                         "that which while my our their i".split())
_AFTER_CUT = re.compile(r",|\b(?:with|and|who|while|that|which)\b", re.I)
# Words that only join a claim to its surroundings, and counts: never new facts by themselves (figures have their own check).
_JOINING = frozenset(rq.distinct_roots("during across through throughout within before after including both one two three four five six seven eight "
                                       "nine ten eleven twelve dozen"))
# Words that say where or how, not what: they never decide which job a claim belongs to.
_CONTEXT = frozenset(rq.distinct_roots(
    "team teams staff people others small new daily weekly monthly retail hospitality healthcare education office store shop workplace school "
    "classroom community "
    "environment setting industry company organization business service services customer client busy fast paced high volume detail oriented "
    "dedicated effective track record ability approach mindset bring brings professional position "
    "evening morning afternoon night weekend weekday overnight shift holiday peak rush"))  # when, not what

_WORD = re.compile(r"[A-Za-z]+")
_PAST = re.compile(r"\b(?:\w{3,}ed|made|built|wrote|ran|took|kept|drove|spoke|taught|chose|found|held|sent|set)\b", re.I)
_NOT_ACTIONS = frozenset("experienced skilled detailed dedicated focused organized motivated committed oriented qualified certified trained "
                         "based paced related interested supported assisted helped required needed used involved advanced added worked".split())
_IRREGULAR = {"made": "make", "built": "build", "wrote": "write", "ran": "run", "took": "take", "kept": "keep", "drove": "drive",
              "spoke": "speak", "taught": "teach", "chose": "choose", "found": "find", "held": "hold", "sent": "send"}


def _action_root(word: str) -> str:
    """"planned", "plans" and "plan" are one action; so are "counted" and "counts"."""
    w = _IRREGULAR.get(word.lower(), word.lower())
    for suffix in ("ing", "ed", "es", "s"):
        if w.endswith(suffix) and len(w) - len(suffix) >= 3:
            w = w[: -len(suffix)]
            if len(w) > 3 and w[-1] == w[-2] and w[-1] not in "ls":
                w = w[:-1]
            break
    return w[:-1] if w.endswith("e") and len(w) > 3 else w


def _acts(clause: str, is_title: bool = False, own: bool = False):
    """(kind, match) for each claim in the clause that is the person's own: not denied, not something they helped with or were learning, not
    another person's job, and not done to them ("supervised by"). own: the clause is the member's, read as evidence. It then backs nothing it only
    studied, was trained in or saw someone else do; a resume that says such a thing is still checked."""
    helped = None if is_title else _HELPING.search(clause)  # the whole clause: "supports kitchen leadership" needs its next words
    negated = _NEGATED.search(clause)
    topics = _topics(clause) if own and not is_title else []
    received = _RECEIVED if own else None
    written = [(kind, found) for kind, pattern in _KIND_RES.items() for found in pattern.finditer(clause)]
    for kind, found in written + [("teach", found) for found in _GAVE_TRAINING.finditer(clause)]:
        word, before, after = found.group(0).lower(), clause[:found.start()], clause[found.end():]
        if (helped and helped.start() < found.start()) or (negated and negated.start() < found.start()):
            continue
        if _REFERRED.fullmatch(word) and not _BECAME.search(before):
            someone = _SOMEONE.search(before)
            if (someone and someone.group(1).lower() not in _MYSELF) or (_PERSON_NOUN.fullmatch(word) and _ANOTHERS.search(before)):
                continue
        if _ABSTRACT_NOUN.fullmatch(word) and _ABSTRACT_ELSEWHERE.search(before):
            continue
        if after.startswith(("'s", "\u2019s")) or _ANOTHER_WHO.search(before):
            continue
        if is_title and kind in ("lead", "head", "manage") and _someone_elses_title(clause, found):
            continue
        if _helps_or_learns(clause, found):
            continue
        # "... and leading the closing shift" is something they were doing, whatever was being studied before it
        activity = word.endswith("ing") and re.search(r"\band\s+$", before) and re.match(r"\s+(?:the|our|my)\b", after)
        if (_STUDIED.search(before) and not activity) or (word not in _VERB_FORMS and (
                _NAMES_A_COURSE.match(after) or (_ENROLLED.search(before) and _NAMES_A_PROGRAM.match(after))
                or (received and received.search(before) and _NAMES_TRAINING.match(after)))):
            continue
        if own and not is_title and (_in_a_topic(topics, found.start()) or _done_by_or_to_another(clause, found)):
            continue
        if re.match(r"\s+by\b(?!\s+(?:me|myself)\b)", after) and word.endswith(("ed", "led", "seen", "ught", "sold")):
            continue
        yield kind, found


def claim_words(text: str) -> set[str]:
    """The words of `text` that make a claim this module checks, backed or not, so that an older check can leave them to it."""
    return {w.lower() for clause in _clauses(_NOT_CLAIMS.sub(" ", str(text or ""))) for _, found in _acts(clause)
            for w in _WORD.findall(found.group(0))}


def _modifiers(clause: str, found) -> str:
    """The one or two words right before a claim ("client portfolio" management, "office" manager)."""
    before = []
    for token in reversed(re.findall(r"[A-Za-z]+|,", clause[: found.start()])[-2:]):
        if token == "," or token.lower() in _BEFORE_STOP:
            break
        before.append(token)
    return " ".join(before)


def _about(clause: str, found) -> set[str]:
    """The roots of what a claim is about."""
    after = _AFTER_CUT.split(clause[found.end():])[0]
    return rq.distinct_roots(_modifiers(clause, found) + " " + after) - _CONTEXT - _JOINING


class OwnWords:
    """The member's own words, by where they were said. roles: {"title", "organization", "lines"} for each saved job or service record.
    facts: confirmed facts and interview answers. skills: saved skills and picked terms. names: employers and schools, which are never claims."""

    def __init__(self, roles: list[dict], facts: list[str] = (), skills: list[str] = (), names: list[str] = ()):
        named = sorted({n.strip() for n in list(names) + [r.get("organization", "") for r in roles] if len(n.strip()) >= 4}, key=len, reverse=True)
        self._names = re.compile("|".join(rf"(?<!\w){re.escape(n)}(?!\w)" for n in named), re.I) if named else None
        self._teaches = any(_TEACHING_TITLE.search(r.get("title", "")) for r in roles)
        self._places: dict[int, set[str]] = {}  # every word said in one place: a role (0, 1, ...), the facts (-1), the skills (-2)
        self._claims: list[tuple[int, str, set[str]]] = []  # (place, kind, the words of the line that makes it)
        self._lesser: list[tuple[set[str], set[str]]] = []  # (words, kinds) of lines that say a smaller part: helping, or showing others how
        self._helped: list[tuple[set[str], set[str]]] = []  # (action roots after a helping word, words of that line)
        self._did: set[str] = set()  # action roots the person used without a helping word
        self._positions: set[str] = set()  # "manager", "director": named in a title, or said of themselves
        self._vocabulary: set[str] = set()  # every word they used at all
        self._said: set[str] = set()  # every clause of theirs, as written
        self.sentences: list[str] = []  # their own job sentences, to put back
        self._titles = {_action_root(w) for role in roles for w in _WORD.findall(role.get("title", ""))}
        for index, role in enumerate(roles):
            self._places[index] = rq.distinct_roots(f"{role.get('title', '')} {role.get('organization', '')}")
            self._read(index, role.get("title", ""), is_title=True)
            for line in role.get("lines") or []:
                label = re.match(r"^\s*(?:transferable\s+)?skill\s*:\s*", line, re.I)
                self._read(index, line[label.end():] if label else line)
                if label:
                    self._read_skill_name(index, line[label.end():])
                else:
                    self.sentences += [s for s in rq._evidence_sentences(line) if s]
        for index, lines in ((-1, facts), (-2, skills)):
            self._places[index] = set()
            for line in lines:
                self._read(index, line)
                if index == -2:
                    self._read_skill_name(index, line)
        self._jobs = set().union(*(self._places[place] for place in range(len(roles))))
        self._title_words = set().union(*(rq.distinct_roots(role.get("title", "")) for role in roles))
        self._history = set().union(self._vocabulary, *self._places.values(), rq.distinct_roots(" ".join(named)))

    def _mask(self, text: str) -> str:
        """The text with employer names and phrases that claim nothing blanked out, the same length as before."""
        text = _NOT_CLAIMS.sub(lambda m: " " * len(m.group(0)), str(text or ""))
        if self._teaches:
            text = _CLASSROOM.sub(lambda m: " " * len(m.group(0)), text)
        return self._names.sub(lambda m: " " * len(m.group(0)), text) if self._names else text

    def _read(self, place: int, line: str, is_title: bool = False) -> None:
        words = rq.distinct_roots(" ".join(c[: n.start()] if (n := _NEGATED.search(c)) else c for c in _clauses(line)))
        self._places[place] |= words
        self._vocabulary |= rq.distinct_roots(line)
        masked = _spaced(self._mask(line))
        self._said |= {_plain(clause) for clause in _cut(masked)}
        # where the line manages people ("managed a team", "managed and trained staff", "team management"): only a management word inside such
        # a stretch counts. People named elsewhere on the line, perhaps only helped with or denied, are not its own.
        managed_people = [people.span() for people in _MANAGES_PEOPLE.finditer(masked)]
        end = 0
        for clause in _cut(masked):
            start = masked.index(clause, end)  # each clause is a piece of `masked`, in order
            end = start + len(clause)
            for kind, found in _acts(clause, is_title, own=True):
                word = found.group(0).lower()
                self._claims.append((place, kind, words))
                if word in ("manager", "managers", "director", "directors"):
                    self._positions.add(word.rstrip("s"))
                    if is_title and word.startswith("manager") and not _SOLO_MANAGER.search(clause):
                        self._claims.append((place, "lead", words))
                at = start + found.start()
                if kind == "head" or (kind == "manage" and any(first <= at < last for first, last in managed_people)):
                    self._claims.append((place, "lead", words))
            if is_title:
                for found in _LEADING_TITLE.finditer(clause):
                    if not _someone_elses_title(clause, found) and not _helps_or_learns(clause, found):
                        self._claims.append((place, "lead", words))
                        if found.group(0).lower() == "head":
                            self._claims.append((place, "head", words))
                continue
            if _STUDY.search(clause):
                continue
            said = clause[: n.start()] if (n := _NEGATED.search(clause)) else clause
            helping, here = _HELPING.search(said), rq.distinct_roots(said)
            if helping:
                self._lesser.append((here, set(_KINDS)))
                self._helped.append(({_action_root(w) for w in _WORD.findall(said[helping.end():])}, here))
                self._did |= {_action_root(w) for w in _WORD.findall(said[: helping.start()])}  # "Packed orders, helping ..."
            else:
                self._did |= {_action_root(w) for w in _WORD.findall(said)}
            if _COACHING.search(said):
                self._lesser.append((here, {"lead", "manage"}))

    def _read_skill_name(self, place: int, line: str) -> None:
        """A skill they saved, named as a noun, backs the same kind of claim: "Staff training" is training others."""
        name = line.split(" \u2014 ")[0]
        for kind, pattern in (("teach", _TAUGHT_SKILL), ("manage", _DIRECTED_SKILL)):
            if pattern.fullmatch(name):
                self._claims.append((place, kind, rq.distinct_roots(name)))

    def _holds(self, position: str, clause: str, found) -> bool:
        """A position is backed where a title or their own words name it. "Manager" also by people they led, or by managing the very thing
        ("office manager" after "Managed the office")."""
        if position in self._positions:
            return True
        if position == "director":
            return False
        which = rq.distinct_roots(_modifiers(clause, found)) - _PLAIN_WORDS
        if not which:
            return any(made == "lead" for _, made, _ in self._claims)
        return any(which <= words for _, made, words in self._claims if made == "manage")

    def _backed(self, kind: str, clause: str, found) -> bool:
        word = found.group(0).lower()
        if word in ("manager", "managers", "director", "directors"):
            return self._holds(word.rstrip("s"), clause, found)
        # managing people is leading them: managing a thing does not back it
        kinds = {"lead"} if kind == "manage" and _MANAGES_PEOPLE.search(clause) else {kind}
        acts = [(place, words) for place, made, words in self._claims if made in kinds]
        if not acts:
            return False
        about = _about(clause, found)
        if len(about - self._history) >= 2:
            return False  # two or more words the history never uses: a new claim, as for a bullet
        known = about & self._history
        if not known:
            return True
        job_words = known & self._jobs  # a word only the Skills list or a fact holds belongs to no job

        def fits(place: int) -> bool:  # a saved skill or fact may name colleagues by the member's own job title: "trained new cashiers"
            own_title = self._title_words if place < 0 and kind in ("lead", "teach") else set()
            return job_words - own_title <= self._places[place]

        if job_words and not any(fits(place) for place, _ in acts):
            return False  # what it is about belongs to another job
        # their words say a smaller part in this very thing, and never this claim about it
        return any(known & words for _, words in acts) or not any(known & words for words, kinds_ in self._lesser if kind in kinds_)

    def _helping_dropped(self, clause: str) -> str:
        helped, negated = _HELPING.search(clause), _NEGATED.search(clause)
        for found in _PAST.finditer(clause):
            word = found.group(0).lower()
            if word in _NOT_ACTIONS or (helped and helped.start() < found.start()) or (negated and negated.start() < found.start()):
                continue
            action = _action_root(word)
            if action in self._did:
                continue
            about = rq.distinct_roots(clause) - _CONTEXT
            if any(action in actions and (about & words) - rq.distinct_roots(word) for actions, words in self._helped):
                return clause[found.start():]
        return ""

    def overclaim(self, text: str) -> str:
        """The words of `text` that claim a bigger part than the member's own words say, or "" when it claims no more than they do."""
        for clause in _clauses(self._mask(text)):
            if _plain(clause) in self._said:
                continue  # their own words, said again, claim nothing more
            for kind, found in _acts(clause):
                if not self._backed(kind, clause, found):
                    return _phrase(clause[found.start():])
            dropped = "" if _STUDY.search(clause) else self._helping_dropped(clause)
            if dropped:
                return _phrase(dropped)
        return ""

    def claimed(self, text: str) -> set[str]:
        """The claim words of a short label (a headline phrase, a group heading) that the member's own words back."""
        if self.overclaim(text):
            return set()
        return {w.lower() for _, found in _acts(self._mask(text)) for w in _WORD.findall(found.group(0))}

    def own_sentence(self, text: str) -> str:
        """The ONE job sentence of theirs about the same thing, or "" when none or several could stand in."""
        def said(words: str) -> set[str]:  # the words that name something, "planned" and "plan" alike
            return {_action_root(w) for w in _WORD.findall(words) if rq.distinct_roots(w) - _CONTEXT}

        wanted = said(_KIND_WORDS.sub(" ", self._mask(text)))
        wanted = (wanted - self._titles) or wanted  # "Office assistant who ...": the job's own name is not what the sentence is about
        found = []
        for sentence in self.sentences:
            shared = wanted & said(sentence)
            # most of what the drafted sentence was about, or theirs is not a stand-in for it
            if wanted and len(shared) >= min(2, len(wanted)) and len(shared) * 2 > len(wanted) and not _NEGATED.search(sentence) \
                    and not self.overclaim(sentence) and sentence not in found:
                found.append(sentence)
        return found[0] if len(found) == 1 else ""


def _phrase(text: str) -> str:
    """A claim as quoted back to the member: its first words, no trailing punctuation."""
    return " ".join(text.split()[:5]).strip(" ,:;-")
