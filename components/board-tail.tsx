import type { ReactNode } from "react";

/**
 * THE END OF THE BOARD'S DOCUMENT: the history, then a column of breathing room
 * where the dock stands, then the plan as one picture.
 *
 * Owner, 2026-11-29: "one blank column to the left of question as breathing
 * room. another to the right which will contain the plan as one picture no
 * scrolling like in vertical layout (literally copy paste)".
 *
 * Each part is a block in the board's last pane, and the CSS gives each one a
 * column of its own (app/globals.css, `board-blank-column` /
 * `board-plan-column`), so the ORDER HERE IS THE ORDER ON SCREEN: breathing
 * room, plan.
 *
 * With no question waiting nothing is added — the document ends at the history
 * — and with no plan neither column is there at all, rather than standing
 * empty beside the question.
 */
export function BoardTail({
	children,
	question,
	plan,
}: {
	/** The history's tail: the empty-session filler and the streaming line. */
	children?: ReactNode;
	/** The dock's column: a blank block, present while a question is waiting. */
	question?: ReactNode;
	/** What goes in the column to the question's right; kept as a node so the
	 *  plan can be portalled in by the caller (its hosts are refs there). */
	plan?: ReactNode;
}) {
	const withPlan = !!question && !!plan;
	return (
		<>
			{children}
			{question ? (
				<>
					{question}
					{withPlan && <div data-testid="board-plan-column">{plan}</div>}
				</>
			) : null}
		</>
	);
}
