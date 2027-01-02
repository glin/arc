# Turn comments

[Timeline](timeline.md) owns turn identity. [Turn cards](turn-cards.md) owns rendering.

## Data model

`view/comments.ts` defines stored parts and comment fields. `turncomments.ts` owns normalization and limits.

Card parts identify the opening prompt, later prompts, summary, answer blocks, and agent messages during the turn. Message parts use message ids. Renaming stored parts requires compatibility with existing workspace comments. The opening-input heading before the response is not a part and never shifts stored response offsets. Comments on the `You asked`, `Assigned task`, or `Scheduled wake` heading after the response use summary. Moving the input before the response draws those comments on the corresponding input. Without a first prompt, they draw on the first ask and unfold the asks. Quotes matching summary or answer text draw there instead of on the heading. Without a first prompt, the first ask becomes the prompt block and stores its comments under prompt.

Shared panel state keeps comments when the panel redraws or hides and when a tab is restored.

## Anchoring a selection

`quoteOf` in `webview/comments.ts` serializes selection quotes as Markdown, with fenced code and a plain-text fallback. `offsetOf` supplies the saved offset. A clicked block without a selection saves the offset of its start. `selectionHere` checks endpoints, not intervening nodes. It rejects endpoints in comments, opening-input headings, and ineligible Activity rows.

When the range ends outside the start card or in an excluded region, `selectionHere` tries to move its end back. Non-whitespace text with a client rectangle stops the trim. Text under `data-unquoted` does not. An `img`, `svg`, `canvas`, or `video` with a non-empty bounding box also stops it. The trimmed end must remain in the start card and pass the endpoint checks. The document selection stays unchanged. A selection that starts in the hidden time of a reply or message takes its quote from the first text after it that a quote can hold.

Quote matching lives in `view/comments.ts`. Saved offsets break ties between repeated text. Saving and drawing must count the same card-heading lines. The age and duration in a card heading count as 22 characters toward the offsets of later blocks, whatever they read. Generated model speed text contributes no comment offset or line quote. Selected quotes and copied text retain it. Selections containing generated speed text also store a matching quote without that text. Selections wholly inside speed text use their containing line and its starting offset for matching. On agent rows, they use the retained agent-head text and its starting offset. Matches respect word boundaries when a quote starts or ends with a word character. A quote that is one fenced block first matches its code inside fenced blocks, and the saved offset chooses the nearest match. Its tint keeps the Markdown characters in the code. A quote is cut when it ends with the cut mark and is at most one character short of the length limit. A cut quote can end inside a word, and its tint covers the saved characters. In a prompt, the tint of a quote that is not a fenced block uses the quote as typed when the prompt contains it.

Prompt, summary, answer blocks, and messages have separate initial search pools. Message comments use message ids because filtering changes Activity row positions. A reply or message keeps its part whether the response or Activity draws it. If the original part has no match, summary and answer parts search each other, and message parts search other message parts. A comment anchored to an earlier answer stays there while its quote matches, even when the summary repeats it. Unmatched comments remain in the turn's comment list without a text tint. Rows beyond the current batch in Subagents, Dispatched and Commits still count toward quote matching and offsets. A comment on one of those rows appears in the unmatched list until its row shows.

A card draws the whole text of a reply or message in one place, so its comments have one target. `data-unquoted` marks text that no quote holds: the hidden time of a reply or message, a brief Activity row, and the buttons that add Subagents, Dispatched and Commits rows. The quote, its match text and the selected text of a draft all leave it out.

Overlapping comments use flat highlights to keep text offsets independent of drawing order.

## Editing and navigation

While part of the selected text is in view, the selection action stays between the sticky heading and the fixed prompt box. It opens a labelled comment box beside the selected text. The box stays between the sticky heading and the fixed prompt box, choosing the side of the selected text that has room for it. In a panel too short for one line of text and the buttons there, the box covers the heading. Save writes a non-empty comment. A press elsewhere in the same view closes an empty box. Cancel and Escape return focus to the opener or to the turn heading for a reopened box. During input-method composition, Escape leaves the box or edit open and passes to the input method.

The comment box and the comment list have a strong outer outline. The box holds a text field with its own background and border, and Cancel and Save sit below it inside the outer frame. The grip sits in the top right corner of the field, level with the first line of text. When the text scrolls, the scrollbar runs along the right edge of the field and the grip sits to its left. The comment list has a grip at the end of its heading. An open edit in the list uses the same field and button layout. In both places the field border shows the focus line while the text has focus.

The comment box and the comment list can be moved. A drag of the grip moves the surface. So does a drag of the empty part of the button row in the comment box, and a drag of the heading in the comment list. A drag inside the text selects text. On the grip, the arrow keys move the surface 10 pixels a step. A moved surface stays in its place while the text scrolls under it, and a moved list stays open through that scroll. When the panel gets smaller or the prompt box grows, the surface moves inside the space it can use, and it returns when the space returns. Closing a surface or switching sessions forgets its place. A drag takes no focus, selects no text, and leaves an empty box or a hovered list open.

The box and the list share one width. It starts at 36 em, which is 468 pixels at the default text size, and goes down to 18.5 em. A sideways drag of the corner at the bottom right of the surface changes it, and so do Shift+Left and Shift+Right on the grip, 10 pixels a step. The surface stays 6 pixels from the panel edges and the prompt box to leave room for the corner’s press area. A focused Back to the top button can cover the corner. The panel saves it with the session list width. Home on the grip resets the place, the width and a chosen height, and Reset Panel State resets the width.

The text field starts at three lines and grows with its text to 12 lines or half the panel's height, whichever is less. Then it scrolls. It also stops growing where Save would leave the space the surface has. It shrinks when text goes. A surface that was not moved stays on its side of the commented words while it fits there, and changes sides when only the other side has room. When neither side holds the box with three lines, the field gives up one line before the box covers the words. A moved surface grows down to the prompt box and then up.

The corner is the one place where the pointer resizes a surface. It changes the shared width and the height of the text field. In the comment list it changes the height of the edit that last had focus, or of the only open edit. Without such an edit it changes only the width. The corner stays at the bottom right of the list while the comments scroll. The top left corner of the surface stays in its place, so the box can cover the commented words. When the content needs more height than the space below that corner, such as comments that wrap in a narrower list, it scrolls. The surface can move up again when the reader types, opens an edit or moves it, or when the panel or the prompt box changes its height. A drag along one direction leaves the other size as it was chosen. The height starts at three lines, or at two where the field gave up a line, and ends where the surface has no more space above the prompt box, past the 12 lines and half the panel. The field then keeps that height, and longer text scrolls. A resize that cannot change the height on screen keeps the earlier height, or automatic growth. Shift+Up and Shift+Down on the grip change the height 10 pixels a step with the same limits. In the comment list they change the same edit as the corner. Without such an edit they do nothing. The list scrolls to the field being resized. When the panel gets smaller or the prompt box grows, the field shrinks as far as one line. Scroll within the surface to reach Save when there is room for the scroll area. If only the list heading fits, make the panel taller or collapse the prompt box. The field gets its chosen height back when the space returns. Closing the surface forgets the height.

Session setup stays in the Prompt box.

A line mark stands at the start of the block that holds its comments. In a code block, it stands at the start of the first line a comment covers, and comments that start on one line share it. Its accessible name quotes that line. A comment with no tint keeps its mark before the first line. When that mark stands alone there, its accessible name quotes the block.

A line mark opens its comments for editing or deletion without changing neighboring comments. The comment list opens above the prompt box, stays above it while an edit box changes its height, and scrolls under its heading when it is taller than the panel space. Pointer hover can preview the list. Keyboard focus and a press provide the same access.

Card repainting within the current session waits while the reader writes a comment, presses inside its open comment list, or selects card text. A list opened by a press reopens on the redrawn mark. Focus returns to the same list control.

Folding Subagents, Dispatched or Commits keeps a new comment draft whose selection the fold hides. Arc checks the complete selection on its original rows before reopening the comment box. If a fold removes the mark of a saved comment being edited, the list closes. Edit on the saved comment recovers the unsent text. Showing more rows keeps focus on the disclosure.

Switching sessions closes the departing session's comment box or comment list. On return, a saved edit closed by folding one of these lists still waits for Edit. Arc reopens other drafts when it finds their anchors and keeps focus in any active text field or other editable control. Otherwise, Arc focuses the reopened draft's text field. Arc first looks for the exact selection at its original visible position, including selections that start in table headers. It then tries the saved-comment quote placement if it yields a visible selection. Finally, Arc looks for the nearest visible copy of the exact text in the original parts and order. Copies with offsets rank ahead of copies without them. Arc waits for the anchor if the turn card, quoted text, or saved comment is missing. A saved-comment edit whose mark is below the cut of an Activity message shows the whole message. A draft reveals the later prompts it quotes and leaves them open. Dismissing a comment list, including by opening a new comment, keeps its unsaved edits until the reader opens them by hand or returns from another session. Opening a saved-comment edit uses its waiting draft. Saving, canceling, sending, or deleting that comment clears its draft. Archiving a session keeps its drafts. Reset Panel State and a panel reload clear them.

`sweepSource` and `drawnMarks` in `webview/comments.ts` own annotation invalidation. Arc waits to redraw marks while the reader uses the list. It keeps waiting while the reader selects card text. Escape, Save, Cancel, and Delete update marks before returning focus. A mark whose middle is at or below the cut of a bounded Activity message is hidden. It takes no focus or press, and screen readers skip it. `Show all` shows it again. `clipFocus` in `webview/card.ts` applies this rule each time it measures the message or Arc redraws the marks. Folding a message keeps its comments saved and in the comment count. When an open comment list's mark is hidden, by the cut or by a section or card that closes, the list closes and keeps its unsaved edits. Focus on the mark or in the list then follows the next rule. Focus returns to a visible mark on the same line, then the nearest visible mark, then the nearest visible control. Focus restoration never scrolls the panel.

## The comments figure

The figure above the Prompt box counts the comments that the next prompt carries. Its popover opens above it and lists each of them whole. It has one head for each turn, with the headline and time that the prompt gives that turn, in the order the prompt uses: turns newest first and comments oldest first. A turn without a headline reads `Turn without text`. A head takes up to two lines and stays at the top of the box while its comments scroll. Each comment stands under the words it quotes, with its line breaks. A quote that is one fenced code block shows in the editor font without its fence lines. The popover has no button. It redraws when its comments change and closes when the figure leaves.

## Sending comments

`emitComments` groups unsent comments for the selected session and formats them as ordinary reader text beneath the prompt. Queue and draft claims keep stable comment ids. Prompt assembly creates temporary delivery copies when a reset moved the payload to a successor session.

An empty prompt with comments is still a sendable prompt. A prompt without comments is sent unchanged. A queued reset snapshots late unclaimed comments before its control request starts. After the agent accepts the prompt, Arc removes only comments that still match their captured values. Edited comments remain available for the next prompt. While a prompt waits for that answer, its comments keep their marks and no other prompt carries them. A comment edited in that time can go with another prompt. A rejected reset or prompt leaves them on the source cards.

Delivery copies can name a successor session without changing the source comment. That session change does not retain an otherwise unchanged comment.

Compaction does not use prompt assembly and cannot consume comments. Any new non-prompt control must keep that separation.

## Redirecting selected text

[New sessions from existing work](panel-navigation.md#new-sessions-from-existing-work) owns draft setup, labels, and the link to the source session. The draft adds one blank line after the selection.

A clicked block without a selection keeps Add Comment and shows neither redirect action. A stale, changed, or already-used selection cannot create a draft.

## Copying and markdown

`copySummary` in `panelhost.ts` copies stored Markdown, never rendered HTML. [Card and disclosure contracts](turn-cards.md#card-and-disclosure-contracts) owns which texts it copies.

Quote extraction and offset calculation must agree after markup changes, including visually unchanged wrappers.

## Verification

`turncomments.test.ts` covers normalization, matching, grouping, prompt emission, and the width and side rules of `view/comment-size.ts`. `panel.webview.test.ts` covers DOM selection, word boundaries, overlapping highlights, editor controls, focus, and browser messages. `panel.layout.comments.test.ts` checks that marks and editors fit at supported widths. It checks moving, the width and the height from the corner and from the grip, and the growth of the text field. It also checks that edits and deletes in a comment list take the first press, keep the scroll position and focus, redraw the card once, and leave the prompt box unchanged.
