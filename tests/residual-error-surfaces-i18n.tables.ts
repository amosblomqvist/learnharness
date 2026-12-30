// GENERATED FILE — DO NOT HAND-EDIT.
// Regenerate from %TEMP%\opencode\lh-inc16-table-{1..7}.mjs via lh-inc16-guard-gen.mjs.
// Google-locked INC-16 wording (tab 1914945532 batches DEL-1/DEL-2/DICT-SUB/FA/KEYS/CP-1/CP-2/CORE).
export type Pair = readonly [string, string]; // [EN, RU]

// Exact-key literal (no Record annotation): strict index access stays defined.
export const SOURCE_DELETION = {
	"invalidRequest": ["Invalid source deletion request.", "Некорректный запрос на удаление источников."] as Pair,
	"idsMustBeArrays": ["Source and folder IDs must be arrays of non-empty strings.", "Идентификаторы источников и папок должны быть массивами непустых строк."] as Pair,
	"deletionExplicit": ["Session deletion must be explicitly selected or declined.", "Необходимо явно выбрать или отклонить удаление сессий."] as Pair,
	"selectAtLeastOne": ["Select at least one source or folder.", "Выберите хотя бы один источник или одну папку."] as Pair,
	"extractionRunning": ["An extraction is running — try again when the activity dock drains.", "Идёт извлечение — повторите попытку, когда панель активности опустеет."] as Pair,
	"scopeRequired": ["A folder deletion must include the reviewed scope.", "Запрос на удаление папки должен включать проверенную область удаления."] as Pair,
	"folderNotFound": ["This folder no longer exists.", "Эта папка больше не существует."] as Pair,
	"folderScopeChanged": ["The folder changed. Nothing was deleted. Open Delete again to review its current contents.", "Содержимое папки изменилось. Ничего не удалено. Снова откройте окно «Удалить», чтобы проверить текущее содержимое."] as Pair,
	"untitled": ["Untitled", "Без названия"] as Pair,
	"turnInFlightNamed": ["A turn is running in {name} — try again when it finishes", "В сессии {name} выполняется ход — повторите попытку, когда он завершится"] as Pair,
	"jobsRunningNamed": ["Background jobs are still running in {name} — try again when they finish", "В сессии {name} всё ещё выполняются фоновые задачи — повторите попытку, когда они завершатся"] as Pair,
	"extractionWindingDownNamed": ["The extraction of {name} is still winding down — try again in a moment", "Извлечение для сессии {name} ещё завершается — повторите попытку через мгновение"] as Pair,
	"folderDeleteFallback": ["Could not finish deleting the folder. Some sessions may already have been removed; refresh or retry.", "Не удалось завершить удаление папки. Некоторые сессии, возможно, уже удалены; обновите список или повторите попытку."] as Pair,
	"sourceDeleteFallback": ["Could not finish source deletion. Some entries may already have been removed; refresh or retry.", "Не удалось завершить удаление источников. Некоторые записи, возможно, уже удалены; обновите список или повторите попытку."] as Pair,
	"titleQuoted": ["“{title}”", "«{title}»"] as Pair,
	"untitledQuoted": ["“Untitled”", "«Без названия»"] as Pair,
};

// Exact-key literal (no Record annotation): strict index access stays defined.
export const SESSION_DELETION = {
	"turnInFlight": ["A turn is running in this session — try again when it finishes", "В этой сессии выполняется ход — повторите попытку, когда он завершится"] as Pair,
	"jobsRunning": ["Background jobs are still running in this session — try again when they finish", "В этой сессии всё ещё выполняются фоновые задачи — повторите попытку, когда они завершатся"] as Pair,
	"noSuchSession": ["No such session", "Сессия не найдена"] as Pair,
	"extractionWindingDown": ["The session's extraction is still winding down — try again in a moment", "Извлечение для этой сессии ещё завершается — повторите попытку через мгновение"] as Pair,
	"recordRemovalFailed": ["Could not remove the selected session record", "Не удалось удалить запись выбранной сессии"] as Pair,
	// Rebase (#1745 extraction into chat-deletion.ts): upstream dropped the
	// trailing period on recordRemovalFailed; the RU family follows. The four
	// entries below are NEW upstream literals (RU drafted from anchors — Google
	// batch re-check).
	"deletionPending": ["This session is being deleted — try again when deletion finishes.", "Эта сессия удаляется — повторите попытку, когда удаление завершится."] as Pair,
	"bindingUnavailable": ["This session's saved record binding is unavailable — you can delete the session without removing its traces", "Сохранённая привязка записи этой сессии недоступна — можно удалить сессию, не удаляя её следы"] as Pair,
	"coverageClearFailed": ["Could not clear the selected record coverage. The sessions were kept and no plugin purge hook ran.", "Не удалось очистить охват записей выбранных сессий. Сессии сохранены, хук очистки плагина не запускался."] as Pair,
	"purgeTracesFailed": ["Could not remove all selected record traces. The sessions were kept; some traces may already have been removed. Try again.", "Не удалось удалить все следы выбранных записей. Сессии сохранены; некоторые следы, возможно, уже удалены. Повторите попытку."] as Pair,
};

// Exact-key literal (no Record annotation): strict index access stays defined.
export const SOURCE_ORGANIZATION = {
	"sourceNotFound": ["Source no longer exists.", "Источник больше не существует."] as Pair,
	"requestTooLarge": ["Source organization request is too large.", "Запрос на организацию источников слишком велик."] as Pair,
	"missingAction": ["Missing source organization action.", "Отсутствует действие по организации источников."] as Pair,
	"unreadableAction": ["Could not read source organization action.", "Не удалось прочитать действие по организации источников."] as Pair,
	"saveFailedOrg": ["Could not save source organization.", "Не удалось сохранить организацию источников."] as Pair,
	"corruptRecord": ["Could not read source organization. Its data is invalid or newer than this app.", "Не удалось прочитать организацию источников. Её данные повреждены или созданы в более новой версии приложения."] as Pair,
	"emptyName": ["Name must be a non-empty string.", "Имя должно быть непустой строкой."] as Pair,
	"parentFolderGone": ["Parent folder no longer exists.", "Родительская папка больше не существует."] as Pair,
	"folderGone": ["Folder no longer exists.", "Папка больше не существует."] as Pair,
	"moveIntoSelfDenied": ["A folder cannot be moved into itself or its descendants.", "Папку нельзя переместить в саму себя или в её дочерние папки."] as Pair,
	"onlyEmptyFolders": ["Only empty folders can be removed. Move their entries out first.", "Удалять можно только пустые папки. Сначала переместите из них записи."] as Pair,
};

// Exact-key literal (no Record annotation): strict index access stays defined.
export const DICTATION_TOKEN = {
	"deepgramMintForbidden": ["Deepgram rejected token minting (403 Forbidden): check that your API key has the Member role (or higher) in the Deepgram console, as required to mint temporary dictation tokens.", "Сервис Deepgram отклонил выпуск токена (403 Forbidden): убедитесь, что у вашего API-ключа в консоли Deepgram назначена роль Member (или выше), необходимая для выпуска временных токенов диктовки."] as Pair,
	"deepgramAuthRejected": ["Deepgram rejected authentication (401): check your Deepgram API key in Settings → Providers → Dictation and replace it if invalid or revoked.", "Сервис Deepgram отклонил аутентификацию (401): проверьте ваш API-ключ Deepgram в разделе «Настройки → Провайдеры → Диктовка» и замените его, если он недействителен или отозван."] as Pair,
	"tokenGrantFailed": ["Deepgram token grant failed ({status}): {detail}", "Не удалось получить токен Deepgram ({status}): {detail}"] as Pair,
	"grantNoToken": ["Deepgram grant returned no token", "Сервис Deepgram не вернул токен"] as Pair,
	"unreachableWithDetail": ["Deepgram unreachable ({detail})", "Сервис Deepgram недоступен ({detail})"] as Pair,
	"unreachableBare": ["Deepgram unreachable", "Сервис Deepgram недоступен"] as Pair,
	"tokenRouteStatus": ["Deepgram token route {status}", "Ошибка маршрута токенов Deepgram ({status})"] as Pair,
};

// Exact-key literal (no Record annotation): strict index access stays defined.
export const SUBSCRIPTION_CLIENT = {
	"statusUnavailable": ["Subscription status is unavailable.", "Статус подписки недоступен."] as Pair,
	"connectionChangeFailed": ["The subscription connection could not be changed.", "Не удалось изменить подключение подписки."] as Pair,
	"allowSignInTab": ["Allow a sign-in tab to open, then try again.", "Разрешите открытие вкладки входа, затем повторите попытку."] as Pair,
	"invalidSignInAction": ["Invalid sign-in action.", "Некорректное действие входа."] as Pair,
	"signInTabClosed": ["The sign-in tab was closed. Cancel and try again.", "Вкладка входа была закрыта. Нажмите «Отмена» и повторите попытку."] as Pair,
};

// Exact-key literal (no Record annotation): strict index access stays defined.
export const FILE_ACCESS_FLAT = {
	"configErrorUnreadable": ["File-access configuration error: preferences cannot be read. Repair File access in Settings → Agent → Tools.", "Ошибка конфигурации доступа к файлам: не удалось прочитать настройки. Восстановите «Доступ к файлам» в разделе «Настройки → Агент → Инструменты»."] as Pair,
	"configErrorInvalidPolicy": ["File-access configuration error: invalid policy. Repair File access in Settings → Agent → Tools.", "Ошибка конфигурации доступа к файлам: недопустимая политика. Восстановите «Доступ к файлам» в разделе «Настройки → Агент → Инструменты»."] as Pair,
	"fileAccessBlocked": ["File-access configuration cannot be read reliably. Learner-file access is blocked. Repair File access in Settings → Agent → Tools.", "Не удалось надёжно прочитать конфигурацию доступа к файлам. Доступ к файлам учащемуся заблокирован. Восстановите «Доступ к файлам» в разделе «Настройки → Агент → Инструменты»."] as Pair,
	"noAccessibleFolders": ["Access denied: no accessible allowed folders. Add or repair folders in Settings → Agent → Tools → File access.", "Доступ запрещён: нет доступных разрешённых папок. Добавьте или восстановите папки в разделе «Настройки → Агент → Инструменты → Доступ к файлам»."] as Pair,
};

// Exact-key literal (no Record annotation): strict index access stays defined.
export const FILE_ACCESS_COMPOSITES = {
	"outsideAllowedPrefix": ["Access denied: {absolute} is outside the allowed folders, or no allowed folders are available. ", "Доступ запрещён: путь {absolute} находится за пределами разрешённых папок, или разрешённые папки недоступны. "] as Pair,
	"protectedLocationPrefix": ["Access denied: {absolute} is a protected location. Learner file tools cannot open it. ", "Доступ запрещён: путь {absolute} является защищённым расположением. Инструментам работы с файлами учащегося запрещено открывать его. "] as Pair,
};

// Exact-key literal (no Record annotation): strict index access stays defined.
export const CREDENTIAL_STORAGE = {
	"storageUnavailable": ["Authorization storage is unavailable. No changes were saved.", "Хранилище авторизации недоступно. Изменения не сохранены."] as Pair,
	"unknownKey": ["unknown key \"{id}\"", "неизвестный ключ «{id}»"] as Pair,
	"credentialClearFailed": ["Unable to clear the previous custom transcription credential.", "Не удалось очистить прежние пользовательские учётные данные транскрибации."] as Pair,
};

// Exact-key literal (no Record annotation): strict index access stays defined.
export const CUSTOM_PROVIDER = {
	"staleChanged": ["Custom configuration or credentials changed. Reload configuration and retry.", "Пользовательская конфигурация или учётные данные изменились. Перезагрузите конфигурацию и повторите попытку."] as Pair,
	"saveFailed": ["Unable to save custom configuration. Reload configuration and retry.", "Не удалось сохранить пользовательскую конфигурацию. Перезагрузите конфигурацию и повторите попытку."] as Pair,
	"authStorageUnavailable": ["Custom authorization storage is unavailable. No changes were saved.", "Хранилище пользовательской авторизации недоступно. Изменения не сохранены."] as Pair,
	"baseUrlInvalid": ["Base URL must be http(s), with no credentials, query or fragment.", "Базовый URL должен использовать схему http(s) и не содержать учётных данных, строки запроса или фрагмента."] as Pair,
	"chooseKeylessToClear": ["Choose Keyless to clear authentication.", "Выберите «Без ключа», чтобы очистить аутентификацию."] as Pair,
	"envOwnsKey": ["Environment owns the effective key. Change the environment or explicitly reuse that key.", "Окружение задаёт действующий ключ. Измените окружение или явно разрешите повторно использовать этот ключ."] as Pair,
	"reuseConsent": ["Enter a new key or explicitly allow reuse of the effective existing key for this URL.", "Введите новый ключ или явно разрешите повторно использовать действующий существующий ключ для этого URL."] as Pair,
	"apiKeyModeRequiresKey": ["API key mode requires an effective key.", "Для режима «API-ключ» требуется действующий ключ."] as Pair,
	"noModelsFound": ["No models found at this endpoint. If it has no /models list, add model IDs manually.", "На этом эндпоинте не найдено моделей. Если у него нет списка /models, добавьте ID моделей вручную."] as Pair,
	"noEndpointConfigured": ["No custom endpoint configured", "Пользовательский эндпоинт не настроен"] as Pair,
	"modelListTooLarge": ["Model list exceeds 10000 entries", "Список моделей превышает 10000 записей"] as Pair,
	"bodyExceedsLimit": ["Configuration body exceeds 64 KiB.", "Тело конфигурации превышает 64 КиБ."] as Pair,
	"discoveryFailure": ["{detail}. If this endpoint has no /models list, add model IDs manually.", "{detail}. Если у этого эндпоинта нет списка /models, добавьте ID моделей вручную."] as Pair,
};

// Exact-key literal (no Record annotation): strict index access stays defined.
export const FILE_ACCESS_NOTICES_UNAVAILABLE = {
	"one": ["Skipped {count} unavailable allowed folder(s). Check File access settings", "Пропущена {count} недоступная разрешённая папка. Проверьте настройки «Доступ к файлам»"] as Pair,
	"few": ["Skipped {count} unavailable allowed folder(s). Check File access settings", "Пропущены {count} недоступные разрешённые папки. Проверьте настройки «Доступ к файлам»"] as Pair,
	"many": ["Skipped {count} unavailable allowed folder(s). Check File access settings", "Пропущено {count} недоступных разрешённых папок. Проверьте настройки «Доступ к файлам»"] as Pair,
	"other": ["Skipped {count} unavailable allowed folder(s). Check File access settings", "Пропущено {count} недоступных разрешённых папок. Проверьте настройки «Доступ к файлам»"] as Pair,
};

// Exact-key literal (no Record annotation): strict index access stays defined.
export const FILE_ACCESS_NOTICES_PROTECTED = {
	"one": ["Skipped {protectedRoots} protected allowed folder(s); sensitive-location denials cannot be overridden", "Пропущена {protectedRoots} защищённая разрешённая папка; запреты на доступ к конфиденциальным расположениям нельзя переопределить"] as Pair,
	"few": ["Skipped {protectedRoots} protected allowed folder(s); sensitive-location denials cannot be overridden", "Пропущены {protectedRoots} защищённые разрешённые папки; запреты на доступ к конфиденциальным расположениям нельзя переопределить"] as Pair,
	"many": ["Skipped {protectedRoots} protected allowed folder(s); sensitive-location denials cannot be overridden", "Пропущено {protectedRoots} защищённых разрешённых папок; запреты на доступ к конфиденциальным расположениям нельзя переопределить"] as Pair,
	"other": ["Skipped {protectedRoots} protected allowed folder(s); sensitive-location denials cannot be overridden", "Пропущено {protectedRoots} защищённых разрешённых папок; запреты на доступ к конфиденциальным расположениям нельзя переопределить"] as Pair,
};

