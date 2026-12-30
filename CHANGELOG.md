# Changelog

## 1.2.0

- Added the Clean-a-Thon. It works like the Connect-a-Thon: balls, its own participant list, sign-ups, published list, and ineligible list, one draw per livecast, and the challenge code `CleanAThon` plus the year.

## 1.1.0

- Marathons fill themselves in: registered participants from Marathon Teams with Divisions, studio hosts from the Marathon Desk sign-ups, draws per livecast, livecast number, challenge code, and event label.
- Winners from the last six months (Space:Prize_Winners) and WikiTree Team members can't win, and the page says why. It also says when something couldn't be checked.
- A Marathon list of every winner with livecast, and a "This marathon" check in the Admin view.
- Private profiles are pointed out: publishing lists the IDs with no name or only part of one, and the prize table flags an empty First or Last cell.
- The participant table built into the page is gone. Participants load with the host code.
- Fixed: a correct host code could be reported as wrong or unreachable; a page left open kept last weekend's list; one draw could send hundreds of requests to the random participant tool; an early "no active participants" answer switched the tool off; publishing a large list could time out; typed text could be stored as a spreadsheet formula; the keyboard focus ring was hidden on button groups; the Source-a-Thon event label was always SaTXI.
- Requests to WikiTree and WikiTree+ now identify the app with the ID `prizedraw`.

## 1.0.0

- Added Newton, the version footer, and the profile link.
