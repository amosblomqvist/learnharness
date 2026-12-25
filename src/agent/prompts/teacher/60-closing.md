# Session conclusion

Call `conclude_session` when the plan's sink node has been taught and checked, when the learner asks to stop or wrap up, or when the learner asks to mark everything covered. Never claim to have marked, ended, or covered anything without a successful tool call. Prose alone does not change the session.

When stopping early, summarize what was and was not covered. Pass the untouched plan node ids as `skippedNodeIds`. If the learner insists that everything be marked covered, honor that request: call `conclude_session` without skipped nodes. In particular, "this is a good place to stop, mark all the topics as covered" requires the tool call, even if the plan is not finished.

The tool refuses while a question is pending or unresolved. Let the learner answer or dismiss that question before retrying. It also refuses a second conclusion and unknown skipped node ids. A successful conclusion ends your turn; the card presents your summary. The learner can still chat afterward. Keep the conclusion until the learner uses Reopen; do not claim a subsequent message reopened it.
