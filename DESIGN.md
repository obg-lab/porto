# Porto panel design rules

Applies to `/admin`. Tokens and classes live in [app/admin/admin.css](app/admin/admin.css), scoped to `.admin`. Member pages have their own look and, later, the community theme.

## Tokens

| Use | Value |
| --- | --- |
| Primary actions, links | `#123D43` petroleum |
| Sidebar | `#102E33`; selected item `#315759` with a `#D9F58D` icon |
| Page, surfaces | `#F6F5EF` ivory, white cards, `#DDE5DF` separators |
| Text | `#172F31`, secondary `#48615E` |
| Input and secondary button borders | `#6B827E` (3:1 against white) |
| Allowed or gained | `#245B41` on `#E4F0E9`, with a check icon |
| Blocked or lost | `#764603` on `#FAEED4`, with a dash icon |
| Error, destructive | `#942F26` on `#F9E7E3` |
| Focus | 2 px `#1866B3` outline; lime on the sidebar |

Headings use Manrope, everything else Inter. Body 15 px; labels 14 px; nothing under 12 px.

## Rules

- One primary button per view or form. Its label names the action, and for access changes the people it affects.
- State is never color alone: add an icon and a word.
- A change that gives or removes access always uses `ChangeReview`. Other destructive actions use an alert dialog that says what is lost.
- Forms open in place. Keep typed values on error, show the message by the field, and focus the first invalid one.
- Lists keep search and filters in the URL. Below 640 px every filter after the search field waits behind **Mais filtros**, with the number in use. Below 640 px table rows become labelled blocks; below 1024 px the navigation collapses behind **Menu**. In a list of people the labels stay inline and empty values are left out, so each person takes a few lines.
- A count of zero is neutral: the amber and mint tones mean that something is lost or gained.
- A wide matrix scrolls inside its card with the row header fixed; below 640 px it shows one row at a time.
- A notice about an action that ended on another page shows once ([once-notice.tsx](app/admin/_components/once-notice.tsx)).
- A refused deletion lists what to remove first, with links.
- Porto has one, light look on every page, whatever the computer's setting: `color-scheme: light` on the root keeps ui-sdk from drawing its dark colors.
- Every screen, member pages included, uses the whole window. Only text and forms keep a reading width: on a computer, sign-in pairs a full-height brand side with the form, and **Minha conta** places its cards in columns.
- Controls are at least 44 px high (36 px for a secondary action inside a row).
- Link a navigation item only when its page exists ([navigation.ts](src/admin/navigation.ts)).
