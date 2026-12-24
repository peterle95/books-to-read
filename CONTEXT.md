# Reading Plans

This context defines the language for planning books across a quarterly reading period and tracking progress against that plan.

## Readers

**Reader**:
A person with their own reading plans, reading history, and reading preferences.
_Avoid_: Shared login, household

**Reading library**:
A reader's collection of books, current and saved reading plans, reading history, and reading preferences.
_Avoid_: Shared plan, book catalogue

**Reading partner**:
The other reader permitted to view a reader's entire reading library, but not change it.
_Avoid_: Co-owner, editor

## Planning

**Reading plan**:
A dated set of books, reading relationships, deadlines, and rest days that describes the intended reading work for a planning period.
_Avoid_: Daily calculation, rolling plan

**Current reading plan**:
The single reading plan in use by a reader. Starting another plan moves that reader's previous one into reading-plan history.
_Avoid_: Latest saved copy, queued quarter

**Queued quarter**:
A draft for a future reading period. It becomes a reading plan when activated.
_Avoid_: Current reading plan, archived plan

**Baseline schedule**:
The persisted schedule created when a reading plan is calculated, including each book's planned start date, deadline, and daily reading target.
_Avoid_: Current pace, estimate

**Schedule revision**:
A saved version of a reading plan's schedule. An explicit baseline recalculation or deadline override creates a new revision; logging progress does not.
_Avoid_: Sync revision, pace refresh

**Current required pace**:
The daily amount needed from the present date to finish a book's remaining work by its deadline; it does not alter the baseline schedule.
_Avoid_: Daily target, baseline pace

**Reading day**:
A calendar day on which the plan expects reading; it is any plan day not marked as a rest day.
_Avoid_: Available day, active day

**Rest day**:
A plan-wide calendar date on which no book has a reading target.
_Avoid_: Skip day, holiday

**Deadline override**:
An explicit deadline assigned to an individual book after the baseline schedule is calculated.
_Avoid_: Custom pace, reschedule

## Book relationships

**Page density**:
A reader's estimate of how long a page in a physical book takes to read: Light, Standard, or Dense. Density changes how books share reading days, not how their pages are counted.
_Avoid_: Page count, font size, observed reading pace

**Simultaneous group**:
A consecutive set of books planned as one shared reading stream, normally sharing a start date and deadline while their daily targets are split by their remaining work.
_Avoid_: Bundle, series

**Independent schedule**:
A book schedule that is no longer governed by a simultaneous group's shared deadline, while retaining its assigned start date.
_Avoid_: Ungrouped book, detached book

## Reading history

**Reading-plan snapshot**:
A complete record of user-meaningful reading-plan state, including plan dates, books and progress, reading history, rest days, schedules, overrides, groups, and settings.
_Avoid_: Session export, sync metadata

**Plan difference**:
A user-meaningful value change, addition, or missing item found by comparing a reading-plan snapshot with the current reading plan.
_Avoid_: JSON difference, sync update

**Reading session**:
A recorded instance of reading part of a book on a calendar date, including the resulting page position or time remaining.
_Avoid_: Entry, log item

**Reading history**:
The collection of a book's reading sessions, used to review and manage how reading progressed over time.
_Avoid_: Entries list, activity feed

**Carry-forward progress**:
The position at which an unfinished book starts in a new reading plan. It reflects earlier reading without counting it as a new session.
_Avoid_: Opening session, copied sessions

**Remove from plan**:
Take a book out of the current reading plan while keeping its reading history. Deleting the book's data is a separate choice.
_Avoid_: Delete book data

**Delete book data**:
Erase a book's recorded reading sessions and progress across plans while retaining its planned targets and deadlines. Restoring an older copy does not undo the deletion.
_Avoid_: Remove from plan

**Observed reading pace**:
The rate of actual reading over a period, calculated from reading history.
_Avoid_: Daily target, current required pace, reading projection

**Day group**:
A reading-history summary for one calendar date, combining that day's total reading and, when applicable, its individual reading sessions.
_Avoid_: Daily entry, date card

**Session chain**:
The progression of a book's reading sessions in canonical session order, where each session's reading amount is the progress difference from the previous session.
_Avoid_: File order, entry list

**Canonical session order**:
The ordering of reading sessions by calendar date, then page position, then stable session ID; the order readers validate and writers persist.
_Avoid_: File order, creation order

## Reading forecasts

**Forecast category**:
A set of books whose reading history provides a shared estimate of future reading capacity. Physical books, digital books, and audiobooks are separate forecast categories; their reading capacity is not pooled.
_Avoid_: Shared pace across all books

**Reading projection**:
An estimate of a book's future progress based on its forecast category's recorded reading history and shared reading capacity, separate from its baseline schedule and current required pace. Within an active simultaneous group, unfinished books split that capacity equally; as books finish, the remaining members share the freed capacity.
_Avoid_: Reading commitment, guaranteed progress

**Projection range**:
An estimated range of plausible future reading progress around a reading projection, reflecting uncertainty in reading behavior rather than guaranteed bounds.
_Avoid_: Random variation, best-case and worst-case guarantees

**Estimated finish date**:
The date on which a reading projection reaches the end of a book.
_Avoid_: Deadline, promised finish date

**Estimated finish range**:
An estimated window of earlier and later dates when a book may be completed, consistent with its projection range rather than a guaranteed completion window.
_Avoid_: Deadline range, guaranteed completion window
