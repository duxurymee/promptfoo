CREATE TABLE `local_auth_owner` (
	`id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL,
	`failed_login_count` integer DEFAULT 0 NOT NULL,
	`lockout_level` integer DEFAULT 0 NOT NULL,
	`locked_until` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "local_auth_owner_singleton_check" CHECK("local_auth_owner"."id" = 'owner')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `local_auth_owner_username_unique` ON `local_auth_owner` (`username`);--> statement-breakpoint
CREATE TABLE `local_auth_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`audience` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_activity_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`owner_id`) REFERENCES `local_auth_owner`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "local_auth_sessions_audience_check" CHECK("local_auth_sessions"."audience" IN ('web', 'cli'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `local_auth_sessions_token_hash_unique` ON `local_auth_sessions` (`token_hash`);--> statement-breakpoint
CREATE INDEX `local_auth_sessions_expires_at_idx` ON `local_auth_sessions` (`expires_at`);