# Form Engine Help

This help is for people filling in a form. Each form collects one record of a data table: every question is a field of that table, and questions with choices take their answers from the field's picklist. How the form was made, and the data standard its answers follow, are under **Acknowledgements** at the end.

## Filling in a form

### Moving around

- The menu on the left lists the form's sections. **Back** and **Next** at the foot of each section follow the same order.
- **All in one** shows every section on one page, which is handy for printing or a final check.
- Some sections open as a list of parts. Choose a part to open it.
- On a narrow screen, the menu button at the top left opens and closes the menu.
- Your browser's **Back** and **Forward** buttons move between the pages of the form you've visited, so Back returns to the page you were just on rather than leaving the form. A page's address ends in `#section=` and its name, so you can bookmark or share a link that opens at that page.

### Answering

- **Chips** are short picklist choices. Click one to choose it; click it again to clear it. Where a question takes several answers, each chip turns on and off by itself.
- **Option lists** work the same way, for choices too long for chips. A round mark means pick one; a square mark means pick any.
- Some choices, such as "None of the above", clear your other choices for that question when you pick them. Picking another choice clears them in turn.
- **Pulldown picklists** open a searchable list when you click the field. Type to narrow the list, then choose with the mouse or the arrow keys and Enter. In a picklist that takes several answers, tick each one, then press Enter or click away.
- **Dates and times** open a calendar. You can also type the date in the box, in the format shown (for example 2026-12-19).
- **Date ranges** have a start and an end date. The end date can't be before the start.
- **Lists of free text** (several answers without a picklist) open a chip editor. Type a value and press Enter to add it. Click a chip to change it, or its × to remove it.
- **Numbers** show the lowest and highest values allowed under the box, when there are limits.
- **Enter** after typing an answer in a box, or after choosing from a picklist or calendar with the keyboard, goes on to the next question. In a box of several lines, Enter starts a new line instead.
- A red message under a question means the answer doesn't fit what the form expects, such as a number out of range or text in the wrong format. The banner at the top counts these and any required questions (marked *) still unanswered.
- A choice with a dashed border, or marked "auto", was chosen by the form's rules from your other answers.

### Questions that appear and disappear

The form can show follow-up questions under a choice, and show or hide whole questions and sections, as you answer. An answer to a question that is hidden again no longer counts, but it is kept: if the question comes back, so does your answer.

### Messages and help

- An **i** button next to a question or choice opens its help in the **Messages** panel.
- A **book** button opens a longer document. **Return to the form** closes it.
- A round **?** at the far right of a question, where the form shows them, opens guidance on how to answer it.
- Some answers bring up advice or an alert in the Messages panel by themselves.

### The "Finished response" button

Some questions that take several answers end with a **Finished response** button. Press it when you have picked everything that applies to you.

- Pressing it lets the form react to your full set of answers: any advice or alert for that combination appears in the Messages panel.
- When a message appears, the page waits about 2 seconds so you can see it, then moves to the next question. With no message, it moves on at once.
- **Move to the next question** in the menu turns this moving off (and the move after pick-one answers too).
- When the page moves to the next question, it puts that question's first answer just under your mouse pointer, so you can answer without moving the mouse (as far as the page can scroll). It never scrolls the question's own wording off the top: with the pointer high up, the answer stops a little below it. With the keyboard or a touch screen, the question is shown in the middle of the window instead.
- Pressing the button doesn't save or submit anything, and you can change your answers and press it again.

### Submitting

Some forms end a section with a **Submit** button (it may have another label). Pressing it checks the whole form first:

- If questions need attention, a banner says how many, each section in the menu shows a red count, and the page moves to the first one. Those questions get a red edge with the reason: a required question without an answer, or an answer that doesn't fit, such as a number out of range. Questions that are hidden or disabled don't count. The counts go down as you fix them.
- When nothing needs attention, the form saves your answers as a file marked as submitted, with the time, and says so at the top of the page. Nothing is sent over the internet: pass the file on as the form's instructions say.

### Saving your answers

- **Save answers** downloads your answers as a data file (JSON): one record of the form's table, with each answer under its field's name. Picklist answers are saved as the picklist's values, numbers and yes/no as such, and several answers as a list. The file also notes when it was saved (`saved`), the form's name, title and version, the random order's `seed` when the form shuffles its questions (the same seed gives the same order), and, for a submit, when the answers were `submitted`. Nothing is sent anywhere: the form runs entirely in your browser, from this one page.
- **Open answers** loads saved answers back into the same form, from a file saved here or another data file of the same table (JSON or YAML). Fields the form doesn't have are left out, and you're told which; answers that the form's rules set are worked out again by the rules.
- **Print** prints the current page. Choose **All in one** first to print everything.
- **Start over** clears every answer, after asking.

## Acknowledgements

This form was made with the form editor of [DataHarmonizer](https://github.com/cidgoh/DataHarmonizer)'s Schema Builder, and runs on its form engine. The answers it saves conform to the form's data specification, a [LinkML](https://linkml.io) schema ([LinkML on GitHub](https://github.com/linkml/linkml)), so the saved file also opens in DataHarmonizer on the same template.
