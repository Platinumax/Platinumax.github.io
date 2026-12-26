# Испытания VFM на телевизоре

Управляющий агент добавляет новые записи в конец файла в формате `## QA <ID>` с уникальным ID, датой, ID задания, версией и итогом. Приложите текст диагностики или наблюдение. Укажите отдельно результат установки, запуска, открытия «Диагностики», каталога и воспроизведения, если они проверялись. Перед публикацией удалите пароли, токены и параметры авторизации из URL.

## QA VFM-QA-20261212-001

- Дата: 2026-12-12
- Задание: VFM-20261212-001
- Версия: 0.1.1
- Устройство: LG 32LH590U-ZE, 05.70.50, webOS 3.4.3-6213, Chrome/38.0.2125.122 WebAppManager, Developer Mode, без root.
- Результат: IPK установлен, диагностический экран виден. `style.css` — тайм-аут. `core.js` и `assets/icon.png` — ошибка загрузки. HTML и встроенный JavaScript выполнились, протокол `file:`. Главный интерфейс отсутствует.
- Источник: отчёт пользователя о тестировании на телевизоре.

## QA VFM-QA-20261212-003-REPORTED

- Дата: 2026-12-12
- Задание: VFM-20261212-001
- Версия: 0.1.2
- Устройство: LG 32LH590U-ZE, webOS 3.4.3.
- Результат: управляющий агент сообщил об успешном запуске, каталоге, постерах, воспроизведении 480p без входа и 720p после входа. Подписка PRO+ не проверялась.
- Дефект: Enter экранной клавиатуры преждевременно отправляет запрос после заполнения одного поля. Исправляется в VFM-20261212-003.
- Источник: секция «QA 0.1.2» задания VFM-20261212-003 в TASK.md. Это переданный результат, а не собственное тестирование агентом разработки.

## QA VFM-QA-20261212-004-AUTH
- Дата: 2026-12-12
- Версия: 0.1.4
- Среда: реальный LG webOS 3.4.3 / Chrome 38
- Статус: FAIL, тестирование продолжается.
- AUTH-01: Enter после логина переводит фокус на Войти вместо поля пароля. Требуется переход в пароль без отправки запроса.
- AUTH-02: увеличить вертикальный отступ кнопки Войти от полей, включая состояние фокуса.
- AUTH-03: ошибки под формой, понятные сообщения без HTTP-кодов; технические детали в диагностике без секретов. Неверный логин/пароль сообщать только при подтвержденной причине.
- AUTH-04: удалить надпись об авторизации напрямую на сервере Filmix.
- AUTH-05: глазик показать/скрыть пароль либо совместимый аналог; по умолчанию скрыт.
- AUTH-06 (P1): после ввода логина и пароля авторизация завершается HTTP 400, экран показывает «Запрос к Filmix не выполнен (HTTP 400)». Причина неизвестна, исследовать реальный контракт API и регрессию относительно 0.1.2; не запрашивать и не публиковать секреты. Проверки сохранения сеанса и авторизованного воспроизведения заблокированы.
- AUTH-07: в главном меню после входа показывать имя или логин и фактический статус подписки, без входа — Войти.
- AUTH-08: по нажатию аккаунта открывать личный кабинет; управление подпиской только при подтвержденной поддержке API, иначе явно обозначить ограничение. Не инициировать оплату автоматически.
- Это промежуточный QA, не отдельная команда RUN; текущую сборку не менять до отдельного задания.
## VFM-QA-20261212-011-012
Pending, not passed. Verify actual API vs mocks vs LG separately.
- AUTH: fresh challenge, correct login, refresh, restart, logout/relogin, one controlled wrong-password test, profile/subscription, no secret leakage, transient 500 handling; web cookie CORS compatibility and guest cookie deletion.
- CAT: compare original signed rating, likes/dislikes and all metadata with HTML; 1 batch per page, no N+1; 429 Retry-After/backoff; TTL 5min, stale values on scroll, bounded cache.
- SORT: rating asc/desc, page 2/3 retains sort, no duplicates; date/year/views/comments/alphabet contract discovery.
- FILTER: category, country, genre, year, quality, translation, dependent choices, language, exclude premieres, reset; verify combined filter and pagination, no guessed IDs.
- NET: UTF-8/windows-1251, Chrome38, CORS, timeouts, verified domain configuration change, invalid domain rejection, no credentials across origins.
- PLAYER: existing authorized playback, permitted qualities/translations, seek/resume; guest vs account, PRO+ only with eligible account; notifications/profile schema as applicable.
- LG: remote focus, vertical scroll, Back, history posters, search, login form, version/build ID. Report evidence and blockers, no fabricated pass.

## QA VFM-QA-20261226-CAROUSEL-031

- Дата: 2026-12-26
- Задание: VFM-20261226-CAROUSEL-031 (ручное)
- Версия: 0.1.31
- Устройство: LG webOS 3.4.3 / Chromium 38.
- Установка приложения и сервиса 0.1.31 подтверждена. Запуск подтверждён запросом foreground app.
- Владелец после визуального теста сообщил: «да вышло довольно таки не плохо», затем одобрил перенос в main. Слабый резерв 0.1.30 заменён более строгим запасом за 240 дней. Полный регресс плеера или диагностики не проводился.
- Эксперимент с сериалами не входит в релиз.
