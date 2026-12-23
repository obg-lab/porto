CREATE TABLE `access_grant` (
	`id` text PRIMARY KEY,
	`resource_id` text NOT NULL,
	`user_id` text,
	`member_group_id` text,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_access_grant_resource_id_access_resource_id_fk` FOREIGN KEY (`resource_id`) REFERENCES `access_resource`(`id`),
	CONSTRAINT `fk_access_grant_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_access_grant_member_group_id_member_group_id_fk` FOREIGN KEY (`member_group_id`) REFERENCES `member_group`(`id`),
	CONSTRAINT "access_grant_one_target" CHECK(("user_id" is null) <> ("member_group_id" is null))
);
--> statement-breakpoint
CREATE TABLE `access_resource` (
	`id` text PRIMARY KEY,
	`key` text NOT NULL UNIQUE,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`url` text,
	`audience` text UNIQUE,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "access_resource_type_valid" CHECK("type" in ('application', 'api')),
	CONSTRAINT "access_resource_audience_valid" CHECK(("type" = 'api') = ("audience" is not null))
);
--> statement-breakpoint
CREATE TABLE `member_group` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL UNIQUE,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `member_group_membership` (
	`member_group_id` text NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `member_group_membership_pk` PRIMARY KEY(`member_group_id`, `user_id`),
	CONSTRAINT `fk_member_group_membership_member_group_id_member_group_id_fk` FOREIGN KEY (`member_group_id`) REFERENCES `member_group`(`id`),
	CONSTRAINT `fk_member_group_membership_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `oauth_client_access_resource` (
	`client_id` text NOT NULL,
	`resource_id` text NOT NULL,
	CONSTRAINT `oauth_client_access_resource_pk` PRIMARY KEY(`client_id`, `resource_id`),
	CONSTRAINT `fk_oauth_client_access_resource_client_id_oauth_client_client_id_fk` FOREIGN KEY (`client_id`) REFERENCES `oauth_client`(`client_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauth_client_access_resource_resource_id_access_resource_id_fk` FOREIGN KEY (`resource_id`) REFERENCES `access_resource`(`id`)
);
--> statement-breakpoint
ALTER TABLE `auth_events` ADD `actor_id` text;
--> statement-breakpoint
ALTER TABLE `auth_events` ADD `target_type` text;
--> statement-breakpoint
ALTER TABLE `auth_events` ADD `target_id` text;
--> statement-breakpoint
ALTER TABLE `auth_events` ADD `details` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `access_grant_user_unique` ON `access_grant` (`resource_id`,`user_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `access_grant_member_group_unique` ON `access_grant` (`resource_id`,`member_group_id`);
--> statement-breakpoint
CREATE INDEX `access_grant_user_idx` ON `access_grant` (`user_id`);
--> statement-breakpoint
CREATE INDEX `access_grant_member_group_idx` ON `access_grant` (`member_group_id`);
--> statement-breakpoint
CREATE INDEX `member_group_membership_user_idx` ON `member_group_membership` (`user_id`);
--> statement-breakpoint
CREATE INDEX `oauth_client_access_resource_resource_idx` ON `oauth_client_access_resource` (`resource_id`);
