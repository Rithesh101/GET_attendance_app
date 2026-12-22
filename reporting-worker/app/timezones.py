from datetime import timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


try:
    IST = ZoneInfo("Asia/Kolkata")
except ZoneInfoNotFoundError:
    # Windows Python installations may omit the IANA database. India currently
    # uses UTC+05:30 year-round, so this is an exact fallback for report dates.
    IST = timezone(timedelta(hours=5, minutes=30), "IST")
