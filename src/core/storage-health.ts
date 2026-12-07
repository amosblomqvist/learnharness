export type StorageStoreName =
	| "sources"
	| "chats"
	| "settings"
	| "auth"
	| "study-schedule"
	| "source-organization"
	| "graph-ledger";

export type StorageIncidentKind =
	| "restored_from_backup"
	| "quarantined"
	| "unreadable"
	| "corrupt_lines"
	| "directory_error";

export interface StorageHealthIncident {
	id: string;
	store: StorageStoreName;
	fileName: string;
	kind: StorageIncidentKind;
	quarantineFile?: string;
	corruptLineCount?: number;
	message: string;
	recordedAt: string;
}

export interface StorageHealthSnapshot {
	incidents: StorageHealthIncident[];
	lockHeld: boolean;
}
