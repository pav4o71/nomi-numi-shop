CREATE TABLE "rate_limit_buckets" (
	"scope" text NOT NULL,
	"key_hash" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"hits" integer DEFAULT 1 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rate_limit_buckets_pkey" PRIMARY KEY("scope","key_hash","window_start"),
	CONSTRAINT "rate_limit_buckets_scope_format_chk" CHECK ("rate_limit_buckets"."scope" ~ '^[a-z_]+$'),
	CONSTRAINT "rate_limit_buckets_key_hash_format_chk" CHECK ("rate_limit_buckets"."key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "rate_limit_buckets_hits_chk" CHECK ("rate_limit_buckets"."hits" >= 1)
);
--> statement-breakpoint
CREATE INDEX "rate_limit_buckets_expires_idx" ON "rate_limit_buckets" USING btree ("expires_at");