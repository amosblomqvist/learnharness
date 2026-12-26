export const LESSON_LEVELS = [
 { label: "Bite size", steps: 1 }, { label: "Short", steps: 2 },
 { label: "Medium", steps: 3 }, { label: "Long", steps: 5 },
 { label: "Lecture and test", steps: 8 },
] as const;
export function isLessonSize(value: unknown): value is number {
 return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5;
}
export function lessonSizeInstructions(value: unknown): string {
 const level = LESSON_LEVELS[(isLessonSize(value) ? value : 1) - 1]!;
 return `Lesson step size: ${level.label}. Target ${level.steps} reasoning steps per teaching batch, with checks grouped according to the content structure rather than exactly one per step. This pacing rule overrides the one-step-before-check rule for this batch. Begin at the learner's demonstrated knowledge boundary. Initial probing remains adaptive, one question at a time. Larger batches may teach dependent steps before testing; connect every step clearly to its prerequisites. Before posing checks, use prepare_lesson_checks to commit the complete ordered checks and answers. Pose only the first check using quiz or explain. After each answer, grade it and pose the next prepared check. On a mistake or uncertainty, pause the remaining checks, repair and recheck the missing understanding, and revise the prepared checks if needed. Do not teach another batch until these checks are resolved. A changed size applies only to the next teaching batch. Never treat material as mastered merely because it was presented.`;
}

export const PROBLEM_LIMITS = [1, 3, 5, 8, 12] as const;
export function problemComplexityInstructions(value: unknown): string {
 const cap = PROBLEM_LIMITS[(isLessonSize(value) ? value : 1) - 1];
 return `Maximum problem complexity: ${cap} meaningful solution steps per question. This is a ceiling, never a required length or target. Mix shorter bite-size checks with realistic cumulative problems, as useful. For unfamiliar new ideas, isolate the idea with a focused check before adding prerequisite overhead. When appropriate, pose realistic field problems or course-exam-style questions integrating earlier lesson material and demonstrated prior knowledge, rather than repeating the pattern of the latest example. Never assume unknown prerequisites, add padding, or force unrelated parts into one problem. You may build a coherent sequence of subproblems toward a synthesis question. Let the content determine the number of checks. Apply changes to the next prepared batch, preserving questions already presented.`;
}
