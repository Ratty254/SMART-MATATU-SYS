(function () {
    const API = window.SmartMatatuAPI;

    if (!API) {
        console.error("SmartMatatuAPI is unavailable.");
        return;
    }

    const ALLOWED_PAYMENT_METHODS = [
        "M-Pesa",
        "Cash",
        "USSD"
    ];

    const CACHE_KEYS = {
        routes: "smart_matatu_cache_routes_v1",
        stagesPrefix: "smart_matatu_cache_stages_v1_",
        transactions: "smart_matatu_cache_transactions_v1",
        queue: "smart_matatu_offline_fare_queue_v1"
    };

    const MAX_SYNC_ATTEMPTS = 5;

    let availableRoutes = [];
    let availableStages = [];
    let isSubmittingPayment = false;
    let isSyncingQueue = false;
    let stageLoadRequestId = 0;

    const elements = {
        form: document.getElementById("fare-collection-form"),

        route: document.getElementById("route-select"),
        boardingStage: document.getElementById("boarding-stage"),
        alightingStage: document.getElementById("alighting-stage"),
        fareCondition: document.getElementById("fare-condition"),

        fare: document.getElementById("fare-amount"),
        passengers: document.getElementById("passenger-count"),
        amountPaid: document.getElementById("amount-paid"),
        mpesaPhone: document.getElementById("mpesa-phone"),
        mpesaPhoneGroup: document.getElementById("mpesa-phone-group"),
        mpesaPromptAmount: document.getElementById("mpesa-prompt-amount"),

        calculatedTotal: document.getElementById("calculated-total"),

        paymentMethods: document.querySelectorAll(
            'input[name="payment_method"]'
        ),

        confirmButton: document.getElementById("confirm-payment"),
        clearButton: document.getElementById("clear-fare-form"),
        syncButton: document.getElementById("syncNowButton"),
        syncBadge: document.getElementById("sync-status-badge"),
        pendingQueueBody: document.getElementById("pendingQueueBody"),

        message: document.getElementById("fare-message"),

        summaryFare: document.getElementById("summary-fare"),
        summaryPassengers: document.getElementById("summary-passengers"),
        summaryPaymentMethod: document.getElementById("summary-payment-method"),
        summaryTotal: document.getElementById("summary-total"),

        recentTransactions: document.getElementById("fare-recent-transactions")
    };

    function readCache(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (err) {
            console.warn("Cache read failed:", key, err);
            return fallback;
        }
    }

    function writeCache(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch (err) {
            console.warn("Cache write failed:", key, err);
        }
    }

    function getOfflineQueue() {
        const queue = readCache(CACHE_KEYS.queue, []);
        return Array.isArray(queue) ? queue : [];
    }

    function saveOfflineQueue(queue) {
        writeCache(CACHE_KEYS.queue, queue);
        updateSyncBadge();
        renderPendingQueue();
    }

    function isNetworkError(error) {
        return (
            !navigator.onLine ||
            error?.name === "TypeError" ||
            /failed to fetch|networkerror|load failed|offline|timeout/i.test(error?.message || "")
        );
    }

    function updateSyncBadge() {
        if (!elements.syncBadge) {
            return;
        }

        const pendingCount = getOfflineQueue().length;
        if (!navigator.onLine) {
            elements.syncBadge.textContent = `Offline • ${pendingCount} queued`;
            elements.syncBadge.className = "status-badge status-pending";
        } else if (isSyncingQueue) {
            elements.syncBadge.textContent = `Syncing • ${pendingCount} remaining`;
            elements.syncBadge.className = "status-badge status-pending";
        } else if (pendingCount > 0) {
            elements.syncBadge.textContent = `Online • ${pendingCount} pending sync`;
            elements.syncBadge.className = "status-badge status-pending";
        } else {
            elements.syncBadge.textContent = "Online • Synced";
            elements.syncBadge.className = "status-badge status-active";
        }
    }

    function renderPendingQueue() {
        if (!elements.pendingQueueBody) {
            return;
        }

        const queue = getOfflineQueue();
        if (queue.length === 0) {
            elements.pendingQueueBody.innerHTML = `
                <tr>
                    <td colspan="6" class="empty-state">
                        No offline fares waiting to sync.
                    </td>
                </tr>
            `;
            return;
        }

        elements.pendingQueueBody.innerHTML = queue
            .map(entry => {
                const payload = entry.payload || {};
                const statusText = entry.last_error
                    ? `Retry (${entry.last_error})`
                    : "Pending Sync";

                return `
                    <tr>
                        <td><code>${entry.client_tx_id}</code></td>
                        <td>${payload.paymentmethod || "Cash"}</td>
                        <td>${payload.passengers || 1}</td>
                        <td>${formatCurrency(payload.total || 0)}</td>
                        <td>${new Date(entry.queued_at || payload.dateTime || Date.now()).toLocaleString()}</td>
                        <td>${statusText}</td>
                    </tr>
                `;
            })
            .join("");
    }

    function enqueueOfflineTransaction(transactionData) {
        const queue = getOfflineQueue();
        const clientTxId = transactionData.client_tx_id || transactionData.id;
        const existingIndex = queue.findIndex(item => item.client_tx_id === clientTxId);

        const record = {
            client_tx_id: clientTxId,
            queued_at: new Date().toISOString(),
            attempts: 0,
            last_error: null,
            payload: {
                ...transactionData,
                client_tx_id: clientTxId,
                offline_queued: true
            }
        };

        if (existingIndex >= 0) {
            queue[existingIndex] = record;
        } else {
            queue.push(record);
        }

        saveOfflineQueue(queue);
        return record;
    }

    function formatCurrency(amount) {
        return API.formatMoney(Number(amount) || 0);
    }

    function getSelectedPaymentMethod() {
        const selected = document.querySelector(
            'input[name="payment_method"]:checked'
        );

        return selected ? selected.value : "";
    }

    function getAmountToCollect(requiredTotal) {
        const rawAmountPaid = elements.amountPaid?.value;
        if (rawAmountPaid !== undefined && rawAmountPaid !== null && String(rawAmountPaid).trim() !== "") {
            const parsed = Number(rawAmountPaid);
            return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
        }
        return requiredTotal;
    }

    function toggleMpesaInput(amountToPrompt = 0) {
        const isMpesa = getSelectedPaymentMethod() === "M-Pesa";
        if (elements.mpesaPhoneGroup) {
            elements.mpesaPhoneGroup.style.opacity = isMpesa ? "1" : "0.75";
        }
        if (elements.mpesaPhone) {
            elements.mpesaPhone.required = isMpesa;
        }
        if (elements.mpesaPromptAmount) {
            elements.mpesaPromptAmount.textContent = formatCurrency(amountToPrompt);
        }
    }

    function showFareMessage(message, type = "info") {
        if (!elements.message) {
            return;
        }

        elements.message.textContent = message;
        elements.message.hidden = false;
        elements.message.className = "message-box";

        if (type === "error") {
            elements.message.classList.add("error");
        } else if (type === "success") {
            elements.message.classList.add("success");
        } else {
            elements.message.classList.add("info");
        }
    }

    function clearFareMessage() {
        if (!elements.message) {
            return;
        }

        elements.message.textContent = "";
        elements.message.hidden = true;
        elements.message.className = "message-box";
    }

    function setSubmittingState(submitting) {
        if (!elements.confirmButton) {
            return;
        }

        elements.confirmButton.disabled = submitting;
        elements.confirmButton.textContent = submitting
            ? "Processing..."
            : "Confirm Payment";
    }

    function getRouteId(route) {
        return route.id ?? route.route_id;
    }

    function getRouteLabel(route) {
        const code = route.route_code || "";
        const name = route.route_name || route.name || "";

        return [code, name].filter(Boolean).join(" - ") ||
            `Route ${getRouteId(route)}`;
    }

    function getStageId(stage) {
        return stage.id ?? stage.stage_id;
    }

    function getStageOrder(stage) {
        const order = Number(stage.stage_order);
        return Number.isFinite(order) ? order : Number.MAX_SAFE_INTEGER;
    }

    function getStageName(stage) {
        return stage.stop_name ||
            stage.stage_name ||
            stage.name ||
            `Stage ${getStageId(stage)}`;
    }

    function isAllowedPaymentMethod(method) {
        return ALLOWED_PAYMENT_METHODS.includes(method);
    }

    function resetPaymentSummary() {
        if (elements.summaryFare) {
            elements.summaryFare.textContent = formatCurrency(0);
        }

        if (elements.summaryPassengers) {
            elements.summaryPassengers.textContent = "0";
        }

        if (elements.summaryPaymentMethod) {
            elements.summaryPaymentMethod.textContent = "Not selected";
        }

        if (elements.summaryTotal) {
            elements.summaryTotal.textContent = formatCurrency(0);
        }

        if (elements.calculatedTotal) {
            elements.calculatedTotal.textContent = formatCurrency(0);
        }

        toggleMpesaInput(0);
    }

    function calculateFare() {
        const fare = Number(elements.fare?.value || 0);
        const passengers = Number(elements.passengers?.value || 0);

        const validFare = Number.isFinite(fare) && fare > 0;
        const validPassengers = Number.isInteger(passengers) && passengers > 0;

        const requiredTotal = validFare && validPassengers
            ? fare * passengers
            : 0;
        const amountToPrompt = getAmountToCollect(requiredTotal);

        if (elements.calculatedTotal) {
            elements.calculatedTotal.textContent = formatCurrency(requiredTotal);
        }

        if (elements.summaryFare) {
            elements.summaryFare.textContent = formatCurrency(validFare ? fare : 0);
        }

        if (elements.summaryPassengers) {
            elements.summaryPassengers.textContent = validPassengers ? passengers : 0;
        }

        if (elements.summaryPaymentMethod) {
            elements.summaryPaymentMethod.textContent =
                getSelectedPaymentMethod() || "Not selected";
        }

        if (elements.summaryTotal) {
            elements.summaryTotal.textContent = formatCurrency(requiredTotal);
        }

        toggleMpesaInput(amountToPrompt);
        return requiredTotal;
    }

    async function applyConfiguredStageFareIfAvailable() {
        const routeId = elements.route?.value;
        const boardingId = elements.boardingStage?.value;
        const alightingId = elements.alightingStage?.value;

        if (!routeId || !boardingId || !alightingId || String(boardingId) === String(alightingId)) {
            return;
        }

        try {
            const fares = await API.getRouteFares(routeId);
            const match = Array.isArray(fares)
                ? fares.find(f =>
                    String(f.boarding_stage_id) === String(boardingId) &&
                    String(f.alighting_stage_id) === String(alightingId)
                )
                : null;

            if (match && Number(match.fare) > 0 && elements.fare && !elements.fare.value) {
                elements.fare.value = Number(match.fare);
                calculateFare();
            }
        } catch (error) {
            // Optional prefill; conductor can still enter trip fare manually
        }
    }

    function renderRouteOptions(routes, fromCache = false) {
        if (!elements.route) {
            return;
        }

        availableRoutes = Array.isArray(routes)
            ? routes.filter(route =>
                String(route.status || "").toLowerCase() === "active" &&
                String(route.verification_status || "").toLowerCase() === "approved"
            )
            : [];

        elements.route.innerHTML = '<option value="">Select a route</option>';

        if (availableRoutes.length === 0) {
            elements.route.innerHTML =
                '<option value="">No approved routes available</option>';

            showFareMessage(
                fromCache
                    ? "Offline: no cached approved routes available."
                    : "There are currently no active and administrator-approved routes available.",
                "info"
            );
            return false;
        }

        availableRoutes.forEach(route => {
            const option = document.createElement("option");
            option.value = getRouteId(route);
            option.textContent = getRouteLabel(route);
            elements.route.appendChild(option);
        });

        return true;
    }

    async function loadRoutes() {
        if (!elements.route) {
            return;
        }

        elements.route.innerHTML = '<option value="">Loading routes...</option>';
        availableRoutes = [];

        try {
            const routes = await API.getRoutes();
            if (Array.isArray(routes)) {
                writeCache(CACHE_KEYS.routes, routes);
            }

            const hasRoutes = renderRouteOptions(routes, false);
            if (!hasRoutes) {
                return;
            }

            const nyeriChaka = availableRoutes.find(
                r => String(r.route_code || "").toUpperCase() === "NYR-001"
            );
            if (nyeriChaka && !elements.route.value) {
                elements.route.value = String(getRouteId(nyeriChaka));
                await loadStages(elements.route.value);
            }

            clearFareMessage();
        } catch (error) {
            console.error("Route loading failed:", error);
            const cachedRoutes = readCache(CACHE_KEYS.routes, null);
            if (cachedRoutes) {
                renderRouteOptions(cachedRoutes, true);
                showFareMessage("Offline mode: using cached routes.", "info");
                return;
            }

            elements.route.innerHTML = '<option value="">Unable to load routes</option>';
            showFareMessage(
                error.message || "Unable to load routes. Please try again.",
                "error"
            );
        }
    }

    function resetStageSelects() {
        if (elements.boardingStage) {
            elements.boardingStage.innerHTML =
                '<option value="">Select boarding stage</option>';
            elements.boardingStage.disabled = true;
        }

        if (elements.alightingStage) {
            elements.alightingStage.innerHTML =
                '<option value="">Select alighting stage</option>';
            elements.alightingStage.disabled = true;
        }

        availableStages = [];
    }

    function applyStagesList(stages, fromCache = false) {
        availableStages = Array.isArray(stages)
            ? stages
                .filter(stage =>
                    getStageId(stage) !== undefined &&
                    getStageId(stage) !== null
                )
                .sort((a, b) => getStageOrder(a) - getStageOrder(b))
            : [];

        if (availableStages.length === 0) {
            resetStageSelects();
            showFareMessage(
                fromCache
                    ? "Offline: no cached stages for this route."
                    : "No stages have been configured for this route.",
                "error"
            );
            return;
        }

        populateStageSelects();
        clearFareMessage();
    }

    async function loadStages(routeId) {
        const currentRequestId = ++stageLoadRequestId;

        resetStageSelects();

        if (!routeId) {
            return;
        }

        const cacheKey = `${CACHE_KEYS.stagesPrefix}${routeId}`;

        if (elements.boardingStage) {
            elements.boardingStage.innerHTML = '<option value="">Loading stages...</option>';
        }

        if (elements.alightingStage) {
            elements.alightingStage.innerHTML = '<option value="">Loading stages...</option>';
        }

        try {
            const stages = await API.getRouteStages(routeId);

            if (currentRequestId !== stageLoadRequestId) {
                return;
            }

            if (Array.isArray(stages)) {
                writeCache(cacheKey, stages);
            }

            applyStagesList(stages, false);
        } catch (error) {
            if (currentRequestId !== stageLoadRequestId) {
                return;
            }

            console.error("Stage loading failed:", error);
            const cachedStages = readCache(cacheKey, null);
            if (cachedStages) {
                applyStagesList(cachedStages, true);
                showFareMessage("Offline mode: using cached stages for this route.", "info");
                return;
            }

            resetStageSelects();
            showFareMessage(
                error.message || "Unable to load route stages.",
                "error"
            );
        }
    }

    function populateStageSelects() {
        const selects = [
            {
                element: elements.boardingStage,
                placeholder: "Select boarding stage"
            },
            {
                element: elements.alightingStage,
                placeholder: "Select alighting stage"
            }
        ];

        selects.forEach(select => {
            if (!select.element) {
                return;
            }

            select.element.innerHTML = "";

            const placeholder = document.createElement("option");
            placeholder.value = "";
            placeholder.textContent = select.placeholder;
            select.element.appendChild(placeholder);

            availableStages.forEach(stage => {
                const option = document.createElement("option");
                option.value = getStageId(stage);
                option.textContent = getStageName(stage);
                select.element.appendChild(option);
            });

            select.element.disabled = false;
        });
    }

    function validateFare() {
        const fare = Number(elements.fare?.value);

        if (!Number.isFinite(fare) || fare <= 0) {
            showFareMessage("Enter a valid required fare greater than zero.", "error");
            elements.fare?.focus();
            return false;
        }

        return true;
    }

    function validatePassengers() {
        const passengers = Number(elements.passengers?.value);

        if (!Number.isInteger(passengers) || passengers <= 0) {
            showFareMessage("Enter a valid whole number of passengers.", "error");
            elements.passengers?.focus();
            return false;
        }

        return true;
    }

    function validateRoute() {
        if (!elements.route?.value) {
            showFareMessage("Please select a route.", "error");
            elements.route?.focus();
            return false;
        }

        const selectedRoute = availableRoutes.find(
            route => String(getRouteId(route)) === String(elements.route.value)
        );

        if (!selectedRoute) {
            showFareMessage("The selected route is not available.", "error");
            return false;
        }

        return true;
    }

    function validateStages() {
        const boardingId = elements.boardingStage?.value;
        const alightingId = elements.alightingStage?.value;

        if (!boardingId || !alightingId) {
            showFareMessage("Select both boarding and alighting stages.", "error");
            return false;
        }

        if (String(boardingId) === String(alightingId)) {
            showFareMessage("Boarding and alighting stages cannot be the same.", "error");
            return false;
        }

        const boardingStage = availableStages.find(
            stage => String(getStageId(stage)) === String(boardingId)
        );

        const alightingStage = availableStages.find(
            stage => String(getStageId(stage)) === String(alightingId)
        );

        if (!boardingStage || !alightingStage) {
            showFareMessage("The selected stages are invalid for this route.", "error");
            return false;
        }

        if (getStageOrder(boardingStage) >= getStageOrder(alightingStage)) {
            showFareMessage("The alighting stage must come after the boarding stage.", "error");
            return false;
        }

        return true;
    }

    function validatePaymentMethod() {
        const paymentMethod = getSelectedPaymentMethod();

        if (!paymentMethod) {
            showFareMessage("Please select a payment method.", "error");
            return false;
        }

        if (!isAllowedPaymentMethod(paymentMethod)) {
            showFareMessage("Invalid payment method. Select M-Pesa, Cash or USSD.", "error");
            return false;
        }

        if (paymentMethod === "M-Pesa") {
            if (!navigator.onLine) {
                showFareMessage(
                    "M-Pesa STK Push requires an active internet connection. Switch to Cash or USSD to queue offline.",
                    "error"
                );
                return false;
            }

            const phone = String(elements.mpesaPhone?.value || "").trim();
            if (!phone) {
                showFareMessage("Enter the customer's M-Pesa phone number to send the payment prompt.", "error");
                elements.mpesaPhone?.focus();
                return false;
            }
        }

        return true;
    }

    function validateForm() {
        return (
            validateRoute() &&
            validateStages() &&
            validateFare() &&
            validatePassengers() &&
            validatePaymentMethod()
        );
    }

    function generateTransactionId() {
        const now = new Date();
        const year = String(now.getFullYear()).slice(-2);
        const month = String(now.getMonth() + 1).padStart(2, "0");
        const day = String(now.getDate()).padStart(2, "0");
        const time =
            String(now.getHours()).padStart(2, "0") +
            String(now.getMinutes()).padStart(2, "0") +
            String(now.getSeconds()).padStart(2, "0");
        const random = Math.floor(100 + Math.random() * 900);

        return `SM-${year}${month}${day}-${time}-${random}`;
    }

    function getTransactionValue(transaction, keys, fallback = "") {
        for (const key of keys) {
            if (transaction[key] !== undefined && transaction[key] !== null) {
                return transaction[key];
            }
        }
        return fallback;
    }

    function renderRecentTransactions(transactions) {
        if (!elements.recentTransactions) {
            return;
        }

        elements.recentTransactions.innerHTML = "";

        const recent = [...transactions]
            .sort((a, b) => {
                const dateA = new Date(
                    getTransactionValue(a, ["dateTime", "date_time", "created_at"], 0)
                ).getTime();
                const dateB = new Date(
                    getTransactionValue(b, ["dateTime", "date_time", "created_at"], 0)
                ).getTime();
                return dateB - dateA;
            })
            .slice(0, 5);

        if (recent.length === 0) {
            elements.recentTransactions.innerHTML = `
                <tr>
                    <td colspan="6" class="empty-state">
                        No recent transactions found.
                    </td>
                </tr>
            `;
            return;
        }

        recent.forEach(transaction => {
            const row = document.createElement("tr");

            const values = [
                getTransactionValue(transaction, ["id", "transaction_id"], "N/A"),
                formatCurrency(getTransactionValue(transaction, ["fare"], 0)),
                getTransactionValue(transaction, ["passengers"], 0),
                formatCurrency(getTransactionValue(transaction, ["total"], 0)),
                getTransactionValue(
                    transaction,
                    ["paymentmethod", "payment_method", "paymentMethod"],
                    "N/A"
                ),
                getTransactionValue(transaction, ["status"], "Unknown")
            ];

            values.forEach(value => {
                const cell = document.createElement("td");
                cell.textContent = value;
                row.appendChild(cell);
            });

            elements.recentTransactions.appendChild(row);
        });
    }

    async function refreshRecentTransactions() {
        try {
            const transactions = await API.getTransactions();
            const list = Array.isArray(transactions) ? transactions : [];
            writeCache(CACHE_KEYS.transactions, list);
            renderRecentTransactions(list);
        } catch (error) {
            console.error("Recent transaction loading failed:", error);
            const cachedTransactions = readCache(CACHE_KEYS.transactions, null);
            if (cachedTransactions) {
                renderRecentTransactions(cachedTransactions);
                return;
            }

            if (elements.recentTransactions) {
                elements.recentTransactions.innerHTML = `
                    <tr>
                        <td colspan="6" class="empty-state">
                            Unable to load recent transactions.
                        </td>
                    </tr>
                `;
            }
        }
    }

    async function syncOfflineQueue(options = {}) {
        const { notify = false } = options;
        if (isSyncingQueue || !navigator.onLine) {
            updateSyncBadge();
            return { synced: 0, remaining: getOfflineQueue().length };
        }

        const queue = getOfflineQueue();
        if (queue.length === 0) {
            updateSyncBadge();
            return { synced: 0, remaining: 0 };
        }

        isSyncingQueue = true;
        updateSyncBadge();

        let syncedCount = 0;
        const remaining = [];

        try {
            for (const entry of queue) {
                const attempts = (entry.attempts || 0) + 1;
                try {
                    const response = await API.createTransaction(entry.payload);
                    if (response && (response.status === "success" || response.duplicate)) {
                        syncedCount += 1;
                    } else {
                        remaining.push({
                            ...entry,
                            attempts,
                            last_error: response?.message || "Sync rejected"
                        });
                    }
                } catch (error) {
                    const msg = String(error?.message || "Network error");
                    const isDuplicate = /duplicate|already exists|409/i.test(msg);
                    if (isDuplicate) {
                        syncedCount += 1;
                    } else if (attempts < MAX_SYNC_ATTEMPTS) {
                        remaining.push({
                            ...entry,
                            attempts,
                            last_error: msg
                        });
                    } else {
                        remaining.push({
                            ...entry,
                            attempts,
                            last_error: `Manual review (${msg})`
                        });
                    }
                }
            }

            saveOfflineQueue(remaining);

            if (syncedCount > 0) {
                await refreshRecentTransactions();
            }

            if (notify) {
                showFareMessage(
                    `Sync complete: ${syncedCount} synced, ${remaining.length} remaining.`,
                    remaining.length > 0 ? "info" : "success"
                );
            }

            return { synced: syncedCount, remaining: remaining.length };
        } finally {
            isSyncingQueue = false;
            updateSyncBadge();
        }
    }

    async function submitPayment(event) {
        event.preventDefault();

        if (isSubmittingPayment) {
            return;
        }

        clearFareMessage();

        if (!validateForm()) {
            return;
        }

        const fare = Number(elements.fare.value);
        const passengers = Number(elements.passengers.value);
        const requiredTotal = fare * passengers;
        const paymentMethod = getSelectedPaymentMethod();
        const condition = elements.fareCondition?.value || "Standard";

        const rawAmountPaid = elements.amountPaid?.value;
        const amountReceived =
            rawAmountPaid !== undefined && rawAmountPaid !== null && String(rawAmountPaid).trim() !== ""
                ? Number(rawAmountPaid)
                : requiredTotal;

        if (!Number.isFinite(amountReceived) || amountReceived < 0) {
            showFareMessage("Enter a valid non-negative amount paid.", "error");
            elements.amountPaid?.focus();
            return;
        }

        const selectedRoute = availableRoutes.find(
            route => String(getRouteId(route)) === String(elements.route.value)
        );

        const selectedBoardingStage = availableStages.find(
            stage => String(getStageId(stage)) === String(elements.boardingStage.value)
        );

        const selectedAlightingStage = availableStages.find(
            stage => String(getStageId(stage)) === String(elements.alightingStage.value)
        );

        if (!selectedRoute || !selectedBoardingStage || !selectedAlightingStage) {
            showFareMessage("The selected route or stages could not be verified.", "error");
            return;
        }

        const transactionId = generateTransactionId();
        let mpesaReceiptNumber = null;
        let phoneNumber = null;

        isSubmittingPayment = true;
        setSubmittingState(true);

        try {
            if (paymentMethod === "M-Pesa" && amountReceived > 0) {
                phoneNumber = String(elements.mpesaPhone?.value || "").trim();
                showFareMessage(
                    `Sending M-Pesa prompt of ${formatCurrency(amountReceived)} to customer ${phoneNumber}...`,
                    "info"
                );

                const mpesaRes = await API.initiateMpesaPayment({
                    phone_number: phoneNumber,
                    amount: amountReceived,
                    passengers,
                    fare_per_passenger: fare,
                    route_id: Number(getRouteId(selectedRoute)),
                    boarding_stage_id: Number(getStageId(selectedBoardingStage)),
                    alighting_stage_id: Number(getStageId(selectedAlightingStage)),
                    transaction_id: transactionId
                });

                if (mpesaRes?.payment?.mpesa_receipt_number) {
                    mpesaReceiptNumber = mpesaRes.payment.mpesa_receipt_number;
                }
            }

            const transactionData = {
                id: transactionId,
                client_tx_id: transactionId,
                fare,
                passengers,
                total: amountReceived,
                amount_received: amountReceived,
                expected_total: requiredTotal,
                fare_condition: condition,
                paymentmethod: paymentMethod,
                status: amountReceived < requiredTotal ? "Underpaid" : "Paid",
                dateTime: new Date().toISOString(),
                route_id: Number(getRouteId(selectedRoute)),
                boarding_stage_id: Number(getStageId(selectedBoardingStage)),
                alighting_stage_id: Number(getStageId(selectedAlightingStage)),
                mpesa_receipt_number: mpesaReceiptNumber,
                phone_number: phoneNumber
            };

            if (!navigator.onLine && paymentMethod !== "M-Pesa") {
                enqueueOfflineTransaction(transactionData);
                showFareMessage(
                    `Offline: ${paymentMethod} fare queued (${transactionId}) for sync.`,
                    "info"
                );
                resetForm();
                return;
            }

            const response = await API.createTransaction(transactionData);

            if (!response || response.status !== "success") {
                throw new Error(response?.message || "Transaction could not be completed.");
            }

            showFareMessage(
                response.message ||
                    `Payment recorded (${response.transaction?.id || transactionId}).`,
                response.discrepancy_detected ? "info" : "success"
            );

            if (!response.duplicate) {
                resetForm();
            }

            await refreshRecentTransactions();
        } catch (error) {
            console.error("Payment submission failed:", error);
            if (paymentMethod !== "M-Pesa" && isNetworkError(error)) {
                const transactionData = {
                    id: transactionId,
                    client_tx_id: transactionId,
                    fare,
                    passengers,
                    total: amountReceived,
                    amount_received: amountReceived,
                    expected_total: requiredTotal,
                    fare_condition: condition,
                    paymentmethod: paymentMethod,
                    status: amountReceived < requiredTotal ? "Underpaid" : "Paid",
                    dateTime: new Date().toISOString(),
                    route_id: Number(getRouteId(selectedRoute)),
                    boarding_stage_id: Number(getStageId(selectedBoardingStage)),
                    alighting_stage_id: Number(getStageId(selectedAlightingStage)),
                    mpesa_receipt_number: mpesaReceiptNumber,
                    phone_number: phoneNumber
                };
                enqueueOfflineTransaction(transactionData);
                showFareMessage(
                    `Network unavailable: ${paymentMethod} fare queued (${transactionId}) for sync.`,
                    "info"
                );
                resetForm();
                return;
            }

            showFareMessage(
                error.message || "Payment submission failed. Please try again.",
                "error"
            );
        } finally {
            isSubmittingPayment = false;
            setSubmittingState(false);
        }
    }

    function resetForm() {
        stageLoadRequestId++;
        elements.form?.reset();
        resetStageSelects();
        resetPaymentSummary();
        clearFareMessage();
    }

    function initializeEventListeners() {
        elements.fare?.addEventListener("input", calculateFare);
        elements.passengers?.addEventListener("input", calculateFare);
        elements.amountPaid?.addEventListener("input", calculateFare);

        elements.paymentMethods.forEach(input => {
            input.addEventListener("change", calculateFare);
        });

        elements.route?.addEventListener("change", async () => {
            clearFareMessage();
            await loadStages(elements.route.value);
        });

        elements.boardingStage?.addEventListener("change", applyConfiguredStageFareIfAvailable);
        elements.alightingStage?.addEventListener("change", applyConfiguredStageFareIfAvailable);

        elements.form?.addEventListener("submit", submitPayment);

        elements.clearButton?.addEventListener("click", () => {
            resetForm();
        });

        elements.syncButton?.addEventListener("click", async () => {
            if (!navigator.onLine) {
                showFareMessage("Still offline. Queued fares will sync when connection returns.", "error");
                return;
            }
            await syncOfflineQueue({ notify: true });
        });

        window.addEventListener("online", async () => {
            updateSyncBadge();
            const result = await syncOfflineQueue({ notify: false });
            if (result.synced > 0) {
                showFareMessage(`Connection restored: synced ${result.synced} offline fare(s).`, "success");
            }
        });

        window.addEventListener("offline", updateSyncBadge);
    }

    async function initializeFareCollection() {
        resetStageSelects();
        resetPaymentSummary();
        updateSyncBadge();
        renderPendingQueue();
        initializeEventListeners();
        await loadRoutes();
        await refreshRecentTransactions();
        if (navigator.onLine && getOfflineQueue().length > 0) {
            await syncOfflineQueue({ notify: false });
        }
    }

    document.addEventListener("DOMContentLoaded", initializeFareCollection);

    window.SmartMatatuFareCollection = {
        loadRoutes,
        loadStages,
        calculateFare,
        refreshRecentTransactions,
        syncOfflineQueue,
        getOfflineQueue
    };
})();
