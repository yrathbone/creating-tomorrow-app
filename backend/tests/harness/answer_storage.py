"""#695: unsent resume-interview answers are not kept unless the storage switch is on (career/answer_drafts.py).

A test case that exercises the storage switches it on for that case only, through the environment. The change is undone when the
case ends, so a case that does not call this runs with the default: storage off.
"""
from unittest import mock

from career import answer_drafts


def switch_storage_on(case) -> None:
    """Sets CT_UNSENT_ANSWER_STORAGE_ENABLED to 1 for one test case. Call it from setUp, after super().setUp()."""
    patcher = mock.patch.dict("os.environ", {answer_drafts.STORAGE_ENV: "1"})
    patcher.start()
    case.addCleanup(patcher.stop)
