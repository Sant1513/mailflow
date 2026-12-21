# Sample files for the WhatsApp sender

All people, numbers and links are **invented** (this repository is public: never put real people here). Open any of them in Sheets, or paste the rows (without changing the header) into the New send box.

| File | Use it to see |
|---|---|
| `sample-opt-in.csv` | the "Opt in" template: needs Name, Phone, Company, Role, Location, Link |
| `sample-prep-call.csv` | the "Prep Call" template: needs Name, Phone, Company, Date, Time, Link |
| `sample-interview-scheduled.csv` | the "Interview scheduled" template: needs Name, Phone, Company, Date, Time |
| `sample-all-templates.csv` | a paste with a **Template** column, one template per row, like the old sheet |
| `check-step-problems.csv` | the check step: a phone with spaces, a Sheets `.0` number, a too-short number, a duplicate, a missing Time, a missing Location (the bug of the old script), a line break inside a value, a wrong first digit, and an unknown template name |

Phone formats that are accepted: `9000000001`, `+91 90000-00002`, `09000000004`, `9000000003.0` (all become `+91...`), and `+971501234567` (a number typed with a country code keeps it).

Date and Time are plain text exactly as typed (`21-12-2026`, `6:45 PM - 7:30 PM`).
