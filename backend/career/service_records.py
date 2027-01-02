"""Military and volunteer service on a resume (#730).

Saved service prints under its own headings, in the member's own saved words and dates. Plain code builds these lines; the writer never
sees or writes them. A job that is clearly the same work as one saved record is moved under that record's heading, so voluntary work is not
listed as a paid job, and the member can leave either kind off. Where it cannot be told, nothing is moved or left off and the member is told.
"""
import re

from career import provenance, saved_roles
from resume_builder import date_key

KINDS = (("military", "MILITARY SERVICE"), ("volunteer", "VOLUNTEER SERVICE"))

# New member-facing wording, which the founder has not approved.
UNCLEAR = ("We couldn\u2019t tell whether these are the same work as your saved military or volunteer service, so we kept them as separate "
           "entries. Check their dates before you use this resume.")

# "Volunteer Tutor" is voluntary work. A title that starts with "Volunteer" and has one of these words is the work of running volunteers.
_RUNS_VOLUNTEERS = frozenset(
    "administrator bureau center centre coordination coordinator director engagement head lead management manager officer organiser organizer "
    "program programme programs recruiter recruitment relations resources service services specialist supervisor".split())
_VOLUNTARY_WORDS = frozenset(("volunteer", "voluntary", "unpaid"))
# "Unpaid Tutor" says it too. With one of these words the title is about something else ("Unpaid Claims Clerk", "Voluntary Sector Adviser"),
# or names a placement or family care, which stays where the member put it: the title itself already says it was unpaid.
_NOT_SERVICE = frozenset(
    "account accounts apprentice apprenticeship arrears balance balances benefit benefits bill bills carer caregiver charges claim claims "
    "compliance contributions debt debts disclosure externship family fees fines intern internship invoice invoices leave placement practicum "
    "premiums redundancy sector severance tax taxes trainee traineeship wage wages".split())


def says_volunteer(title) -> bool:
    """Does the member's own job title say the work was voluntary? "Volunteer", "Food Bank Volunteer", "Volunteer Tutor", "Unpaid Tutor" or
    "(unpaid)" do; "Volunteer Coordinator" and "Director of Volunteers" name work about volunteers and do not."""
    text = str(title or "").casefold()
    if re.search(r"\(\s*(?:volunteer|voluntary|unpaid)(?:\s+(?:position|role|work))?\s*\)", text):
        return True
    words = _words(text)
    if not words:
        return False
    if words[-1] == "volunteer" or (words[0] == "volunteer" and _RUNS_VOLUNTEERS.isdisjoint(words)):
        return True
    ends = (words[0], words[-1])
    if "unpaid" in ends:
        return _NOT_SERVICE.isdisjoint(words)
    return "voluntary" in ends and _NOT_SERVICE.isdisjoint(words) and _RUNS_VOLUNTEERS.isdisjoint(words)


def _words(text) -> tuple[str, ...]:
    """The words to compare by. "C++", "C#" and "A+" are not "C" and "A"."""
    return tuple(re.findall(r"\w+[+#]*", str(text or "").casefold()))


def _date(value):
    """A saved date as (year, month or None) or "Present"; None when blank; the words themselves when they are not understood."""
    key = date_key(str(value or ""))
    found = re.fullmatch(r"(?:([A-Z][a-z]{2}) )?((?:19|20)\d\d)", key)
    if found:
        return int(found.group(2)), found.group(1)
    return key or None


def _disagree(a, b) -> bool:
    """Two understood dates that cannot be the same one: another year, another month where both give one, or ended beside still going on."""
    if isinstance(a, tuple) and isinstance(b, tuple):
        return a[0] != b[0] or bool(a[1] and b[1] and a[1] != b[1])
    return (isinstance(a, tuple) and b == "Present") or (a == "Present" and isinstance(b, tuple))


def _relation(job: dict, record: dict) -> str:
    """"same", "unclear" or "different": is this saved job the work of this saved service record? The same organization and role is not
    enough by itself; the dates must show it too, to the month where both give one."""
    def role_words(title):
        return [w for w in _words(title) if w not in _VOLUNTARY_WORDS]

    if _words(job.get("organization")) != _words(record.get("organization")) or role_words(job.get("title")) != role_words(record.get("role")):
        return "different"
    pairs = [(_date(job.get(k)), _date(record.get(k))) for k in ("start_date", "end_date")]
    if any(_disagree(a, b) for a, b in pairs):
        return "different"
    alike = all(a == b for a, b in pairs)
    if alike and says_volunteer(job.get("title")):
        return "same"  # the title already says it was voluntary, and the two were saved with the same dates
    if any(a is None or b is None for a, b in pairs):
        return "unclear"
    if alike:
        return "same"
    if not all(a == b or (isinstance(a, tuple) and isinstance(b, tuple)) for a, b in pairs):
        return "unclear"  # words the date reader does not understand
    # one gives a month where the other gives only a year: inside a single year that cannot tell two stints apart
    years = {d[0] for pair in pairs for d in pair if isinstance(d, tuple)}
    return "same" if len(years) > 1 or ("Present", "Present") in pairs else "unclear"


def match(role_records: list[dict], service: dict) -> tuple[dict, list[dict]]:
    """({job id: (kind, which record)} for the saved jobs that are one saved record, the jobs that might be one and cannot be told). A job is
    linked only when exactly one record fits it and no different job fits that record, so the order records were saved in decides nothing."""
    records = [((kind, i), record) for kind, _ in KINDS for i, record in enumerate(service.get(kind) or [])]
    found = {job["id"]: [(key, _relation(job, record)) for key, record in records] for job in role_records}
    same = {job_id: [key for key, how in rows if how == "same"] for job_id, rows in found.items()}
    # the same entry saved twice is one claim on a record; other dates, or one titled as voluntary beside one that is not, are two
    entry = {job["id"]: (_date(job.get("start_date")), _date(job.get("end_date")), says_volunteer(job.get("title"))) for job in role_records}
    claims: dict = {}
    for job_id, keys in same.items():
        for key in keys:
            claims.setdefault(key, set()).add(entry[job_id])
    links = {job_id: keys[0] for job_id, keys in same.items() if len(keys) == 1 and len(claims[keys[0]]) == 1}
    unclear = [job for job in role_records if job["id"] not in links and any(how != "different" for _, how in found[job["id"]])]
    return links, unclear


def _links(role_records: list[dict], service: dict) -> dict:
    """The links worked out for this build on every saved job (routes), or worked out here for a direct caller."""
    links = service.get("links")
    return match(role_records, service)[0] if links is None else links


def _kind_of(job: dict, links: dict) -> tuple[str, int | None] | None:
    """(kind, which record) when a saved job is service: ("volunteer", None) when only its title says so, None when it is just a job."""
    if job["id"] in links:
        return links[job["id"]]
    return ("volunteer", None) if says_volunteer(job.get("title")) else None


def unread_message(kinds: list[str]) -> str:
    """What is shown when saved records could not be read (new wording, not yet approved)."""
    if not kinds:
        return ""
    return (f"We couldn\u2019t read your saved {' and '.join(kinds)} service, so {'it is' if len(kinds) == 1 else 'they are'} "
            "not on this resume.")


def notice(service: dict) -> dict:
    """What the member is told about their saved service, as extra keys of the resume's truth notice: nothing when there is nothing to say."""
    unclear = [" \u2014 ".join(str(part).strip() for part in (job.get("title"), job.get("organization")) if str(part or "").strip())
               for job in service.get("unclear") or []]
    message = " ".join(m for m in (UNCLEAR if unclear else "", unread_message(service.get("unread") or [])) if m)
    return {"service_message": message, "service_items": unclear} if message else {}


def _lines(*blocks) -> list[str]:
    """Saved text as resume lines: one per line the member typed, blanks and internal "Skill:" labels dropped, the same words never twice."""
    lines, seen = [], set()
    for block in blocks:
        for line in str(block or "").split("\n"):
            key = _words(line)
            if key and key not in seen and not provenance.is_skill_label(line):
                seen.add(key)
                lines.append(line.strip())
    return lines


def _entry(record: dict, same_jobs: list[dict]) -> dict:
    """One saved record as printed. What was saved on the matching job is added, so moving it loses none of the member's words."""
    return {"title": str(record.get("role") or "").strip(), "subtitle": saved_roles.heading_line(record),
            "bullets": _lines(record.get("duties"), record.get("achievements"), *(job.get("description") for job in same_jobs))}


def left_off(role_records: list[dict], service: dict) -> list[dict]:
    """The saved jobs that are service of a kind the member chose to leave off this resume."""
    links = _links(role_records, service)
    found = [(job, _kind_of(job, links)) for job in role_records]
    return [job for job, kind in found if kind and not service.get(f"include_{kind[0]}", True)]


def place(resume: dict, role_records: list[dict], service: dict | None) -> dict:
    """The resume with the member's service under its own headings. `service` holds the saved "military" and "volunteer" records and the
    choices "include_military" and "include_volunteer". Only these saved records and jobs can fill a section: anything a draft put under
    "service_sections" is dropped. The input is not changed."""
    out = {k: v for k, v in resume.items() if k != "service_sections"}
    if service is None:
        return out
    links = _links(role_records, service)
    kinds = [_kind_of(job, links) for job in role_records]
    jobs = [j for j in out.get("experience") or [] if isinstance(j, dict)]
    stay, voluntary_jobs = [], []
    for job, r in zip(jobs, saved_roles.tied_records(out, role_records)):
        kind = None if r is None else kinds[r]
        if kind is None:
            stay.append(job)
        elif kind[1] is None:  # no service record: the checked job entry itself moves
            voluntary_jobs.append({"title": job.get("title", ""), "subtitle": job.get("subtitle", ""), "bullets": list(job.get("bullets") or [])})
    sections = []
    for kind, heading in KINDS:
        if not service.get(f"include_{kind}", True):
            continue
        entries = [_entry(record, [job for job, found in zip(role_records, kinds) if found == (kind, i)])
                   for i, record in enumerate(service.get(kind) or [])]
        if kind == "volunteer":
            entries += voluntary_jobs
        if entries:
            sections.append({"heading": heading, "entries": entries})
    out["experience"] = stay
    if sections:
        out["service_sections"] = sections
    return out
