# Синхронизация Apps Script через clasp

GitHub main — источник исходного кода. clasp и GitHub Actions необязательны. Изменения кода в редакторе Apps Script не вносим после привязки.

## Первичная настройка
1. В собственной таблице очереди открой Расширения → Apps Script. Создай или открой выделенный тестовый проект Telegram Publisher. В Project Settings скопируй Script ID (не ID таблицы). Если проект содержит ценный код, сделай резервную копию перед push.
2. Включи Apps Script API: https://script.google.com/home/usersettings
3. В локальной копии репозитория с Node.js 22+ выполни:
   ```bash
   npm install -g @google/clasp@3
   clasp login
   cp .clasp.example.json .clasp.json
   ```
4. Замени REPLACE_WITH_SCRIPT_ID в .clasp.json на Script ID тестового проекта, оставь rootDir: src.
5. Выполни clasp show-file-status и проверь, что отправляются только Code.gs и appsscript.json. clasp push полностью заменяет исходники целевого проекта. Для первичной установки в проверенный пустой тестовый проект выполни clasp push и подтверди замену, если запрошено. Не используй clasp pull поверх репозитория.
6. В Apps Script добавь Script Properties из AUTOMATION.md, выполни checkSetup, после проверки установи PUBLISHING_ENABLED=true, затем installTrigger. Web app deployment не требуется.

## GitHub Actions
Первоначально только ручной запуск workflow Sync Apps Script из ветки main. После успешного теста можно отдельно включить автоматический запуск на push. Workflow не устанавливает триггеры и не отправляет сообщения напрямую, но изменение кода влияет на уже установленные триггеры.

В Settings → Secrets and variables → Actions создай два repository secrets:
- CLASPRC_JSON — содержимое ~/.clasprc.json (OAuth credentials, чувствительный секрет).
- CLASP_JSON — содержимое .clasp.json с правильным scriptId и rootDir src.

Если установлен GitHub CLI и выполнен gh auth login, секреты можно загрузить без отображения содержимого:
```bash
gh secret set CLASPRC_JSON < ~/.clasprc.json
gh secret set CLASP_JSON < .clasp.json
```

Не передавай эти файлы в чат и не коммить. Токен Telegram остаётся только в Script Properties. После настройки запусти Actions → Sync Apps Script → Run workflow → main, проверь журнал и код в Apps Script. При отзыве OAuth-доступа повтори clasp login и обнови секрет. Для автоматического CI используется OAuth пользователя; ограничь доступ к репозиторию и запуску workflow доверенными лицами.

Документация: https://developers.google.com/apps-script/guides/clasp
