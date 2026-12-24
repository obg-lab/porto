CREATE INDEX `auth_events_time_idx` ON `auth_events` (`occurred_at`,`id`);--> statement-breakpoint
CREATE INDEX `auth_events_account_idx` ON `auth_events` (`account_id`,`occurred_at`,`id`);--> statement-breakpoint
CREATE INDEX `auth_events_actor_idx` ON `auth_events` (`actor_id`,`occurred_at`,`id`);--> statement-breakpoint
CREATE INDEX `auth_events_client_idx` ON `auth_events` (`client_id`,`occurred_at`,`id`);--> statement-breakpoint
CREATE INDEX `auth_events_type_idx` ON `auth_events` (`type`,`occurred_at`,`id`);