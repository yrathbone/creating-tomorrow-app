"""A printed job is a saved job (#720). No AI.

The résumé writer sees the member's roles as text, so a draft can rename a job, stretch its dates, add a city, merge two jobs or add one that
never existed. `align` ties each drafted job to a saved role record and takes the printed heading (title, employer, location, dates) from that
record. A drafted job that ties to none is left out and named. `keep_saved_lines` is the other half: when the checks leave out a line drafted
for a saved role, the member's own saved lines that nothing on the résumé draws on are put back, so a true duty is not lost to a check.

A record is {title, organization, location, start_date, end_date, description}, for confirmed roles only.
"""
import re

from career import provenance, resume_quality as rq
from resume_builder import date_key, split_trailing_dates

_SUFFIXES = {"inc", "llc", "ltd", "co", "corp", "company", "incorporated", "the"}  # a writer often adds or drops these in an employer's name
_LITTLE = {"a", "an", "and", "at", "for", "in", "of", "the", "to"}


def _words(text) -> set[str]:
    return set(re.findall(r"\w+", str(text or "").casefold()))  # letters of any script, so two unreadable names are never "the same"


def _sequence(text) -> list[str]:
    return re.findall(r"\w+", str(text or "").casefold())


def _wording(title) -> str:
    """A title as written, ignoring only letter case, spacing, apostrophe style and a closing mark."""
    return " ".join(str(title or "").replace("\u2019", "'").split()).strip(" .,;:").casefold()


def _same_wording(job: dict, record: dict) -> bool:
    """The only drafted titles that may stay as written. "Assistant Manager" is not "Assistant to the Manager"."""
    return _wording(job.get("title")) == _wording(record["title"])


def _title_key(title) -> list[str]:
    """A title's words, in any order, plurals and little words aside. For finding which saved role is meant, never for what prints."""
    words = re.findall(r"\w+", str(title or "").casefold())
    return sorted(provenance._token(w) for w in words if w not in _LITTLE)


def _same_title(job: dict, record: dict) -> bool:
    return _title_key(job.get("title")) == _title_key(record["title"])


def _employer(record: dict) -> set[str]:
    return _words(record["organization"]) - _SUFFIXES or _words(record["organization"])


def _at_employer(job: dict, record: dict) -> bool:
    return bool(_employer(record)) and _employer(record) <= _words(job.get("subtitle"))


def _flat(text) -> str:
    return " ".join(re.sub("[\u2013\u2014]", "-", str(text or "")).casefold().split()).rstrip(" ).")


def _split_heading(job: dict, record: dict) -> tuple[str, bool]:
    """(the part of a drafted second line before its dates, whether those dates are the saved ones, in any format)."""
    saved = [d.strip() for d in (record.get("start_date"), record.get("end_date")) if d and d.strip()]
    before, written = split_trailing_dates(str(job.get("subtitle") or ""))
    if written == [date_key(d) for d in saved]:
        return before, True
    line, want = _flat(job.get("subtitle")), _flat(" - ".join(saved))  # wording the date reader does not know ("Summer 2019")
    if want and line.endswith(want):
        head = line[: -len(want)].rstrip(" -,|(")
        if not split_trailing_dates(head)[1]:
            return head, True
    return before, False


def _drawn_on(job: dict, record: dict) -> int:
    """How many of the role's saved lines the drafted lines use."""
    saved = {"sentences": saved_lines(record)}
    return len({s for bullet in job.get("bullets") or [] for s in provenance._own_sentences_for(str(bullet), saved)})


def _named(records: list[dict], candidates: list[int]) -> list[int]:
    """Of roles whose employer a line names, those with the longest name: a line naming "Target Optical" also contains "Target"."""
    longest = max((len(_employer(records[r])) for r in candidates), default=0)
    return [r for r in candidates if len(_employer(records[r])) == longest]


def _names_as_saved(job: dict, record: dict) -> bool:
    """The drafted line, its dates aside, is exactly this job's saved employer, alone or followed by its saved location."""
    organization = _sequence(record["organization"])
    return _sequence(_split_heading(job, record)[0]) in (organization, organization + _sequence(record.get("location")))


def _before_comma(job: dict, record: dict) -> bool:
    """The words before the first comma are this job's employer: a heading reads "Employer, Location — Dates"."""
    who = _words(_split_heading(job, record)[0].split(",", 1)[0])
    return (who - _SUFFIXES or who) == _employer(record)


def _employers(job: dict, records: list[dict], at: list[int]) -> list[int]:
    """Of the saved jobs whose employer's words are on the drafted line (`at`), those the line is about. Settled before dates are looked at, so
    a wrong date or a word in a location does not move a job to another employer: a saved heading written out exactly comes first, then the
    words before the comma, then the longest name (a line naming "Target Optical" also contains "Target")."""
    return ([r for r in at if _names_as_saved(job, records[r])]
            or [r for r in at if _before_comma(job, records[r])]
            or _named(records, at))


def as_role(record: dict) -> dict:
    """The saved role as the provenance check reads one: everything saved for it is evidence; only its description lines are printable."""
    lines = [line.strip() for line in (record.get("description") or "").split("\n") if line.strip()] + list(record.get("skill_lines") or [])
    return {"title": record["title"], "organization": record["organization"],
            "text": "\n".join([f"{record['title']} {record['organization']}", *lines]), "sentences": saved_lines(record)}


def _dates_match(job: dict, record: dict) -> bool:
    return bool((record.get("start_date") or "").strip() or (record.get("end_date") or "").strip()) and _split_heading(job, record)[1]


def _heading(record: dict) -> str:
    organization, location = record["organization"].strip(), (record.get("location") or "").strip()
    place = organization if not location or location.casefold() in organization.casefold() else f"{organization}, {location}"
    dates = " \u2013 ".join(d.strip() for d in (record.get("start_date"), record.get("end_date")) if d and d.strip())
    return " \u2014 ".join(part for part in (place, dates) if part)


def _heading_is_saved(job: dict, record: dict) -> bool:
    """The drafted line already says only what is saved: the employer's words in order, at most followed by the saved location, and the saved
    dates (or none, when none are saved). Finding the role is looser (`_at_employer`); what prints is not."""
    return _split_heading(job, record)[1] and _names_as_saved(job, record)


def _label(title, subtitle) -> str:
    return " \u2014 ".join(str(part) for part in (title, subtitle) if part)


def saved_lines(record: dict) -> list[str]:
    """The sentences of the role's saved description, in order."""
    return [s for s in rq._evidence_sentences(record.get("description") or "") if s and not provenance.is_skill_label(s)]


def _tie(jobs: list[dict], records: list[dict]) -> list[int | None]:
    """The saved record each drafted job stands for, or None. Each record is used once."""
    tied: list[int | None] = [None] * len(jobs)
    free = list(range(len(records)))

    def take(i: int, record: int) -> None:
        tied[i] = record
        free.remove(record)

    # the same title at the same employer. Which employer the line is about is settled first (_employers). Then exact wording claims first, so
    # two close titles are never swapped; then the stint whose dates agree
    at = [[r for r, record in enumerate(records) if _at_employer(job, record)] for job in jobs]
    employers = [_employers(job, records, found) for job, found in zip(jobs, at)]
    passed_over = [set(found) - set(chosen) for found, chosen in zip(at, employers)]  # on the line, but not the employer it is about
    for same, dated_only in ((_same_wording, True), (_same_wording, False), (_same_title, True), (_same_title, False)):
        for i, job in enumerate(jobs):
            found = [r for r in employers[i] if r in free and tied[i] is None and same(job, records[r])
                     and (not dated_only or _split_heading(job, records[r])[1])]
            if found:  # two jobs can share a heading: the one whose saved lines the draft used
                take(i, max(found, key=lambda r: _drawn_on(job, records[r])))
    # then a renamed job or employer: by title, then by employer, and only when exactly one saved role can be meant. When more than one saved
    # role shares that title or employer, the drafted dates must also match.
    for means in (_same_title, _at_employer):
        for i, job in enumerate(jobs):
            if tied[i] is not None:
                continue
            every = [r for r, record in enumerate(records) if means(job, record)]
            if means is _at_employer:
                every = _named(records, every)
            found = [r for r in every if r in free]
            dated = [r for r in found if r not in passed_over[i] and _dates_match(job, records[r])]  # dates never bring one of those back
            meant = dated or (found if len(every) == 1 else [])
            if len(meant) == 1:
                take(i, meant[0])
    return tied


def _jobs(resume: dict) -> list[dict]:
    return [dict(j) for j in resume.get("experience") or [] if isinstance(j, dict)]


def tied_records(resume: dict, records: list[dict]) -> list[int | None]:
    """The saved role behind each job on the resume (None when none is)."""
    return _tie(_jobs(resume), records)


def heading_line(record: dict) -> str:
    """A saved record's second line: organization (and place, when saved) with its saved dates."""
    return _heading(record)


def drafted_lines(resume: dict, records: list[dict]) -> dict[int, int]:
    """How many lines the writer drafted for each saved role, before any check ran."""
    jobs = _jobs(resume)
    return {r: len(job.get("bullets") or []) for job, r in zip(jobs, _tie(jobs, records)) if r is not None}


def _strike_titles(resume: dict, titles: list[str], profile_text: str) -> tuple[dict, list[dict]]:
    """A job title the draft made up is also left out of the headline and summary, unless the member's own history uses those words."""
    history = provenance._tokens(profile_text)
    phrases = [p for p in (provenance._tokens(t) for t in titles) if p and not provenance._has_phrase(history, p)]
    if not phrases:
        return resume, []
    held: list[dict] = []

    def keep(parts: list[str], where: str) -> list[str]:
        kept = []
        for part in parts:
            if any(provenance._has_phrase(provenance._tokens(part), p) for p in phrases):
                held.append({"where": where, "text": part, "problem": "names a job title that is not in your saved profile"})
            else:
                kept.append(part)
        return kept

    out = dict(resume)
    if out.get("headline"):
        out["headline"] = " | ".join(keep([x.strip() for x in str(out["headline"]).split("|") if x.strip()], "headline"))
    if out.get("summary"):
        out["summary"] = " ".join(keep([s.strip() for s in rq._SENTENCE_SPLIT.split(str(out["summary"])) if s.strip()], "summary"))
    return out, held


def align(resume: dict, records: list[dict], profile_text: str, complete: bool = False) -> tuple[dict, dict, list[int]]:
    """(resume, report, printed): printed[i] is the saved record behind job i of the returned resume. A saved role at the same employer as a
    left-out job is put in its place. complete=True (the general résumé) prints every saved role. The input is not modified."""
    jobs = _jobs(resume)
    tied = _tie(jobs, records)
    used = {r for r in tied if r is not None}
    report = {"roles_changed": [], "roles_held": [], "roles_added": [], "date_gaps": [], "titles_held": []}
    experience: list[dict] = []
    printed: list[int] = []
    made_up: list[str] = []
    split: dict[int, list] = {}  # a saved job the writer split in two: the second entry's lines join the first
    second: dict[int, int] = {}  # each such second entry, and the saved job it joined
    for i, (job, r) in enumerate(zip(jobs, tied)):
        twins = [p for p in tied if r is None and p is not None and _same_title(job, records[p]) and _at_employer(job, records[p])]
        if twins:
            twin = max(_named(records, twins), key=lambda p: _same_wording(job, records[p]))
            split.setdefault(twin, []).extend(job.get("bullets") or [])
            second[i] = twin

    def put(job: dict, r: int) -> None:
        experience.append(job)
        printed.append(r)
        used.add(r)
        start = (records[r].get("start_date") or "").strip()  # some members type a whole range here
        if start and len(split_trailing_dates(start)[1]) < 2 and not (records[r].get("end_date") or "").strip():
            report["date_gaps"].append({"text": _label(job["title"], job["subtitle"])})

    def add_saved(r: int) -> None:
        job = {"title": records[r]["title"], "subtitle": _heading(records[r]), "bullets": saved_lines(records[r])}
        put(job, r)
        report["roles_added"].append({"text": _label(job["title"], job["subtitle"])})

    for i, (job, r) in enumerate(zip(jobs, tied)):
        title, line = str(job.get("title") or ""), str(job.get("subtitle") or "")
        if i in second:  # its lines join the first entry, but its title is still the writer's: screened like any other renamed title
            record = records[second[i]]
            if not _same_wording(job, record):
                made_up.append(title)
                report["roles_changed"].append({"before": _label(title, line), "after": _label(record["title"], _heading(record))})
            continue
        if r is not None:
            renamed, reheaded = not _same_wording(job, records[r]), not _heading_is_saved(job, records[r])
            if renamed:
                job["title"] = records[r]["title"]
                made_up.append(title)
            if reheaded:
                job["subtitle"] = _heading(records[r])
            if renamed or reheaded:
                report["roles_changed"].append({"before": _label(title, line), "after": _label(job["title"], job["subtitle"])})
            if r in split:
                job["bullets"] = list(job.get("bullets") or []) + split[r]
            put(job, r)
            continue
        report["roles_held"].append({"text": _label(title, line)})
        if not any(_same_wording(job, record) for record in records):
            made_up.append(title)
        for other in _named(records, [n for n, record in enumerate(records) if _at_employer(job, record)]):
            if other not in used:
                add_saved(other)
    if complete:
        for other in range(len(records)):
            if other not in used:
                add_saved(other)
    out, report["titles_held"] = _strike_titles({**resume, "experience": experience}, made_up, profile_text)
    return out, report, printed


def keep_saved_lines(resume: dict, records: list[dict], printed: list[int], drafted: dict[int, int]) -> dict:
    """A saved role that ends with fewer lines than were drafted for it gets back the saved lines nothing left on it draws on."""
    experience = []
    for job, r in zip(resume.get("experience") or [], printed):
        bullets = list(job.get("bullets") or [])
        if len(bullets) < drafted.get(r, 0):
            saved = saved_lines(records[r])
            drawn_on = {s for b in bullets for s in provenance._own_sentences_for(b, {"sentences": saved})}
            have = [rq.distinct_roots(b) for b in bullets]
            bullets += [s for s in saved if s not in drawn_on and s not in bullets
                        and not any(rq.distinct_roots(s) and rq.distinct_roots(s) <= words for words in have)]
        experience.append({**job, "bullets": bullets})
    return {**resume, "experience": experience}


def saved_selection(selection: list, records: list[dict]) -> list:
    """The writer's note on which roles it kept, shown beside a targeted result: only saved roles, under their saved title and employer."""
    shown = []
    for entry in selection or []:
        if not isinstance(entry, dict):
            continue
        meant = [r for r in records if _same_title(entry, r) and _employer(r) <= _words(entry.get("organization"))]
        if meant:
            record = max(meant, key=lambda r: (_same_wording(entry, r), len(_employer(r))))
            shown.append({**entry, "title": record["title"], "organization": record["organization"]})
    return shown
