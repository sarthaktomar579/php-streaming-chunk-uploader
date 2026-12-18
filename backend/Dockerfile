FROM php:8.3-fpm-alpine

RUN apk add --no-cache \
    libzip-dev \
    zlib-dev \
    && docker-php-ext-install pdo_mysql zip

COPY php/custom.ini /usr/local/etc/php/conf.d/99-custom.ini
COPY php/www.conf /usr/local/etc/php-fpm.d/zz-custom.conf

WORKDIR /var/www/html

RUN mkdir -p /var/www/html/storage/locks \
    && chown -R www-data:www-data /var/www/html/storage
