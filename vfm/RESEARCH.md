# Интеграция Filmix и проверки совместимости

## Источники

- `go-filmix` на коммите `32e4e4f522537943a035ddf1be303782e0b7f6d0` (MIT) описывает мобильный `/api/v2`, авторизацию устройства и модели фильма и сериала. `fx.js` из магазина Lampa использует этот класс API через CORS-прокси. Исходный код этих проектов не копировался. [go-filmix](https://github.com/n0madic/go-filmix/tree/32e4e4f522537943a035ddf1be303782e0b7f6d0), [магазин расширений Lampa](https://github.com/lampaplugins/store/blob/main/extensions.json)
- Независимый мобильный HTTP-контроль `check_update` вернул JSON. Для прямого HTTPS-запроса `filmixapp.cyou` не прошёл проверку имени сертификата, а `filmixapp.vip` не ответил в срок. Для входа VFM использует другой сервис. [Домены go-filmix](https://github.com/n0madic/go-filmix/blob/32e4e4f522537943a035ddf1be303782e0b7f6d0/client/discover.go)
- Lampac (AGPL-3.0 для изученной версии) содержит серверный адаптер Filmix TV на `https://api.filmix.tv`. VFM написан независимо на JavaScript и опирается на наблюдаемый протокол и проверенные ответы. Не импортирует Lampac и не использует чужой прокси, ключ партнёра или подмену User-Agent. [Маршруты и вход Filmix TV](https://github.com/immisterio/Lampac/blob/main/Modules/OnlinePaid/Filmix/Controllers/FilmixTV.cs), [структуры ответов](https://github.com/immisterio/Lampac/blob/main/Modules/OnlinePaid/Filmix/Models/FilmixTV.cs)

## Протокол шифрованного подключения

| Маршрут Filmix TV | Что подтверждено |
| --- | --- |
| `GET /api-fx/list` с `limit`, `page` и `search` | Реальные ответы с `status`, `items`, `page` и `has_next_page`. Жанры представлены объектами с `id`, `name`, `alt_name`. `Origin: null` разрешён. |
| `GET /api-fx/post/{id}/video-links` | Реальные гостевые ответы. Фильм возвращает массив с `voiceover` и `files`. Сериал возвращает группы по озвучке и сезону с `episodes`. Обнаружены HTTPS HLS и поля `quality` и `proPlus`. |
| `GET /api-fx/request-token` | Получен JSON с `token`, `code`, `expire`. Проверки показали, что выдача временного токена может быть нестабильной. |
| `POST /api-fx/auth` и `GET /api-fx/refresh` | По исходникам Lampac запрос входа содержит `user_name`, `user_passw`, `session` и заголовок `hash`. У запроса обновления `refreshToken` и тот же заголовок. Реальный сервер разрешил необходимые CORS-заголовки в OPTIONS. Успешные вход и обновление с реальным аккаунтом ещё не подтверждены. |
| Публичная карточка Filmix | Наблюдался переход `filmix.fm` → `filmix.gg`. Страница на `filmix.gg` разрешила CORS и предоставила блок `full-story` в Windows-1251. Извлекается текст, без загрузки стороннего HTML в интерфейс. |

Гостевой источник с `proPlus: false`, возвращённый Filmix, отдал HLS v3 по HTTPS. Флаг `proPlus` присутствовал и в гостевом ответе, поэтому сам факт выдачи URL не доказывает право просмотра. VFM скрывает такие варианты до проверки прав конкретной подписки.

## LG webOS

### Отказ загрузки отдельных файлов в 0.1.1

На LG 32LH590U-ZE с Chrome/38.0.2125.122 WebAppManager HTML и встроенный JavaScript выполнились через `file:`, а `style.css`, `core.js` и `assets/icon.png` не загрузились. Проверка `data.tar.gz` показала ожидаемые пути и регистр, режим `0666` у файлов и `0777` у каталога `assets`. Согласно LG, эти пути считаются от `index.html`. Установленные права и реальный адрес документа на телевизоре ещё предстоит сверить. Причина отказа отдельных запросов в WebAppManager не установлена. [Документация LG о пакетных ресурсах](https://webostv.developer.lge.com/develop/getting-started/app-resources)

В 0.1.2 CSS, JavaScript и PNG встраиваются при упаковке. Архив сохраняет отдельные иконки для `appinfo.json` и MP4 для опциональной диагностики плеера. Запуск основного интерфейса проходит без них. В Chromium 38.0.2125.0 проверялся именно HTML из IPK в отдельной пустой папке при недоступной сети. Диагностика показала путь `file:`, базовый URI и рассчитанные адреса, PNG декодировался. Устройство LG на этой версии ещё не испытано.

### Чёрный экран в 0.1.0

Установочный IPK 0.1.0 содержал корректные `appinfo.json`, `index.html`, иконку, стили и три локальных скрипта. Распакованный пакет воспроизвёл пустой экран в Chromium 38.0.2125.0 с `file:`. `core.js` и `filmix.js` успели загрузиться. Парсер отверг весь `app.js` из-за объявления функции `submit` внутри `if (isSearch)` в строгом режиме. Это подтверждённая причина воспроизведения на настольном Chromium 38. Доступ к консоли целевого телевизора получить не удалось.

В 0.1.1 обработчик стал выражением функции. Проверка AST теперь ищет объявления функций внутри блоков управления потоком. Официальный CLI упаковывает JavaScript без минификации, и `verify` сверяет побайтово точку входа и остальные ресурсы внутри IPK. Стартовый экран записан в HTML, базовый CSS встроен, а ресурсы приложения и сетевые запросы загружаются отдельно. Ошибки, тайм-ауты и статусы HTTP выводятся в журнал без секретов.

- LG указывает Chromium 38 для webOS 3.x. Код проверяется парсером ECMAScript 5. В клиенте применяются `XMLHttpRequest`, `localStorage`, DOM и один медиаэлемент. [Версии движка LG](https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine)
- Плеер передаёт MP4 и HLS видеодвижку телевизора. Локальные 240p и 360p клипы сгенерированы из тестовой шкалы и синусоиды, H.264 Baseline и AAC. Нативные HLS, сертификаты хостов CDN, реальные кодеки потоков и управление физическим пультом проверяются на целевой модели. [Протоколы LG](https://webostv.developer.lge.com/develop/specifications/streaming-protocol-drm), [коды пульта](https://webostv.developer.lge.com/develop/guides/magic-remote)
- Схема каталога сверена с работающим каталогом с `paging` и `packages`, вложенным манифестом, URL IPK, размером и SHA-256. VFM публикуется в отдельном каталоге пользователя. [Пример действующего каталога](https://tolgakurtuluss.github.io/awesome-webos/apps.json), [документация Homebrew](https://github.com/webosbrew/apps-repo)
