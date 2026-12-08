export {
	ANTIGRAVITY_CLI_API,
	ANTIGRAVITY_CLI_MINIMUM_VERSION,
	ANTIGRAVITY_CLI_PROVIDER,
} from "../../core/contracts/antigravity-cli.ts";

export enum AntigravityCliError {
	CliNotFound = "agy CLI not found",
	NotSignedIn = "Antigravity CLI is not signed in. Run `agy` or sign in from Settings -> Providers -> External CLI.",
	LaunchFailed = "agy CLI failed to start",
	TimedOut = "agy CLI request timed out",
}
