import type { ReactNode } from "react";

// Only the placeholder is clipped. Actual drafts wrap and grow up to the cap.
export const responseInput = "lh-input min-h-9 max-h-48 flex-1 bg-transparent py-2 data-[empty=true]:truncate";

export function QuestionResponse({
	testId,
	label,
	compacting,
	actions,
	children,
}: {
	testId?: string;
	label?: string;
	compacting?: boolean;
	actions: ReactNode;
	children?: ReactNode;
}) {
	return (
		<div data-testid={testId} className="py-2 pr-2 pl-4">
			{label && <div className="text-xs font-medium text-muted-foreground">{label}</div>}
			<div className="flex items-end justify-end gap-2">
				{children}
				{actions}
			</div>
			{compacting && (
				<span role="status" className="text-xs text-muted-foreground">
					compacting session…
				</span>
			)}
		</div>
	);
}
