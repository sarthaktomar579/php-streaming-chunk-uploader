.PHONY: up down build logs restart-php cleanup cleanup-dry test

up:
	docker compose up -d

build:
	docker compose up --build -d

down:
	docker compose down

logs:
	docker compose logs -f

restart-php:
	docker compose restart php

cleanup:
	docker compose exec php php /var/www/html/bin/cleanup.php --hours=24

cleanup-dry:
	docker compose exec php php /var/www/html/bin/cleanup.php --hours=24 --dry-run

test:
	node tests/verify_resiliency.mjs
