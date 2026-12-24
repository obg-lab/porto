CREATE TABLE `mfa_challenge` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`oauth_query` text,
	`return_to` text,
	CONSTRAINT `fk_mfa_challenge_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `mfa_factor` (
	`user_id` text PRIMARY KEY,
	`id` text NOT NULL,
	`secret` text NOT NULL,
	`last_used_step` integer NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_mfa_factor_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `mfa_failure` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`occurred_at` integer NOT NULL,
	CONSTRAINT `fk_mfa_failure_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `mfa_lock` (
	`user_id` text PRIMARY KEY,
	`locked_until` integer NOT NULL,
	CONSTRAINT `fk_mfa_lock_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `mfa_recovery_code` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`hash` text NOT NULL,
	CONSTRAINT `fk_mfa_recovery_code_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `mfa_setup` (
	`user_id` text PRIMARY KEY,
	`session_id` text NOT NULL,
	`secret` text NOT NULL,
	`replaces` integer NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_mfa_setup_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `session` ADD `mfa_verified_at` integer;--> statement-breakpoint
CREATE INDEX `mfa_challenge_user_idx` ON `mfa_challenge` (`user_id`);--> statement-breakpoint
CREATE INDEX `mfa_failure_user_idx` ON `mfa_failure` (`user_id`,`occurred_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `mfa_recovery_code_unique` ON `mfa_recovery_code` (`user_id`,`hash`);