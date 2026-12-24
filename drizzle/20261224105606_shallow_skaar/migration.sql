CREATE TABLE `account_attempt` (
	`id` text PRIMARY KEY,
	`kind` text NOT NULL,
	`subject` text NOT NULL,
	`occurred_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `account_link` (
	`id` text PRIMARY KEY,
	`purpose` text NOT NULL,
	`token_hash` text NOT NULL UNIQUE,
	`user_id` text,
	`invitation_id` text,
	`email` text,
	`return_to` text,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_account_link_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_account_link_invitation_id_invitation_id_fk` FOREIGN KEY (`invitation_id`) REFERENCES `invitation`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `invitation` (
	`id` text PRIMARY KEY,
	`email` text NOT NULL,
	`group` text NOT NULL,
	`inviter_id` text NOT NULL,
	`delivery_id` text NOT NULL,
	`delivery` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`accepted_at` integer,
	`canceled_at` integer
);
--> statement-breakpoint
ALTER TABLE `user` ADD `password_changed_at` integer;--> statement-breakpoint
CREATE INDEX `account_attempt_idx` ON `account_attempt` (`kind`,`subject`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `account_link_user_idx` ON `account_link` (`user_id`,`purpose`);--> statement-breakpoint
CREATE INDEX `account_link_invitation_idx` ON `account_link` (`invitation_id`);--> statement-breakpoint
CREATE INDEX `invitation_email_idx` ON `invitation` (`email`);--> statement-breakpoint
CREATE INDEX `invitation_created_idx` ON `invitation` (`created_at`,`id`);