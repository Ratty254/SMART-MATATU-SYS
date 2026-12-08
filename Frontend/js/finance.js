"use strict";

(function () {
    const API = window.SmartMatatuAPI;

    function getAuthToken() {
        if (API && typeof API.getAuthToken === "function") {
            return API.getAuthToken() || "";
        }
        return (
            localStorage.getItem("token") ||
            localStorage.getItem("authToken") ||
            sessionStorage.getItem("token") ||
            ""
        );
    }

    function authHeaders() {
        const token = getAuthToken();
        return {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {})
        };
    }

    function showAlert(message, type = "success") {
        const box = document.getElementById("alertBox");
        if (!box) return;

        if (API && typeof API.showMessage === "function") {
            API.showMessage(box, message, type);
            return;
        }

        box.textContent = message;
        box.style.display = "block";
        box.style.padding = "12px 14px";
        box.style.marginBottom = "16px";
        box.style.borderRadius = "8px";
        box.style.color = type === "error" ? "#fca5a5" : "#86efac";
        box.style.background =
            type === "error"
                ? "rgba(239, 68, 68, 0.15)"
                : "rgba(34, 197, 94, 0.15)";
    }

    function fmtMoney(amount) {
        if (API && typeof API.formatMoney === "function") {
            return API.formatMoney(Number(amount) || 0);
        }
        return `KSh ${Number(amount || 0).toLocaleString("en-KE", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        })}`;
    }

    async function apiFetch(url, options = {}) {
        const res = await fetch(url, {
            ...options,
            headers: {
                ...authHeaders(),
                ...(options.headers || {})
            }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new Error(data.message || `Request failed (${res.status}).`);
        }
        return data;
    }

    function currentFilterParams() {
        const params = new URLSearchParams();
        const startDate = document.getElementById("startDate")?.value;
        const endDate = document.getElementById("endDate")?.value;
        const routeId = document.getElementById("filterRoute")?.value;
        const vehicleId = document.getElementById("filterVehicle")?.value;

        if (startDate) params.set("start_date", startDate);
        if (endDate) params.set("end_date", endDate);
        if (routeId) params.set("route_id", routeId);
        if (vehicleId) params.set("vehicle_id", vehicleId);
        return params;
    }

    async function populateDropdowns() {
        const [routesRes, vehiclesRes] = await Promise.all([
            apiFetch("/api/routes"),
            apiFetch("/api/vehicles")
        ]);

        const routeOpts = (routesRes.routes || [])
            .map(r => `<option value="${r.id}">${r.route_name} (${r.route_code})</option>`)
            .join("");

        const vehicleOpts = (vehiclesRes.vehicles || [])
            .map(v => `<option value="${v.id}">${v.plate_number}</option>`)
            .join("");

        document.getElementById("filterRoute").innerHTML =
            `<option value="">All Routes</option>${routeOpts}`;
        document.getElementById("expRoute").innerHTML =
            `<option value="">— Auto / None —</option>${routeOpts}`;
        document.getElementById("reconRoute").innerHTML =
            `<option value="">All Routes</option>${routeOpts}`;

        document.getElementById("filterVehicle").innerHTML =
            `<option value="">All Vehicles</option>${vehicleOpts}`;
        document.getElementById("expVehicle").innerHTML =
            `<option value="">— General / None —</option>${vehicleOpts}`;
        document.getElementById("reconVehicle").innerHTML =
            `<option value="">All Vehicles</option>${vehicleOpts}`;
    }

    async function loadAnalyticsAndPnl() {
        const qs = currentFilterParams().toString();
        const data = await apiFetch(
            `/api/analytics/financial-summary${qs ? `?${qs}` : ""}`
        );
        const kpis = data.kpis || {};

        document.getElementById("kpiRevenue").textContent = fmtMoney(kpis.gross_revenue);
        document.getElementById("kpiBreakdown").textContent =
            `M-Pesa: ${Number(kpis.mpesa_revenue || 0).toFixed(2)} | Cash: ${Number(kpis.cash_revenue || 0).toFixed(2)}`;

        document.getElementById("kpiExpenses").textContent = fmtMoney(kpis.total_expenses);
        document.getElementById("kpiEfficiency").textContent =
            `Collection Efficiency: ${Number(kpis.collection_efficiency_pct || 0).toFixed(1)}%`;

        const netVal = Number(kpis.net_profit || 0);
        const netEl = document.getElementById("kpiNetProfit");
        netEl.textContent = fmtMoney(netVal);
        netEl.className = netVal >= 0 ? "status-paid" : "status-underpaid";

        document.getElementById("kpiMargin").textContent =
            `Margin: ${Number(kpis.profit_margin_pct || 0).toFixed(2)}%`;

        document.getElementById("kpiPassengers").textContent =
            Number(kpis.total_passengers || 0).toLocaleString();
        document.getElementById("kpiTxCount").textContent =
            `${Number(kpis.transaction_count || 0).toLocaleString()} transactions`;

        const vehicleBody = document.getElementById("vehiclePnlBody");
        const vehicles = data.by_vehicle || [];
        vehicleBody.innerHTML = vehicles.length
            ? vehicles
                  .map(v => {
                      const pnl = Number(v.net_profit || 0);
                      const cls = pnl >= 0 ? "status-paid" : "status-underpaid";
                      return `
                          <tr>
                              <td><strong>${v.plate_number}</strong></td>
                              <td>${v.assigned_route_name || "Unassigned"}</td>
                              <td>${fmtMoney(v.revenue)}</td>
                              <td>${fmtMoney(v.expenses)}</td>
                              <td class="${cls}"><strong>${fmtMoney(pnl)}</strong></td>
                          </tr>
                      `;
                  })
                  .join("")
            : `<tr><td colspan="5" class="empty-state">No fleet vehicles registered yet.</td></tr>`;

        const routeBody = document.getElementById("routePnlBody");
        const routes = data.by_route || [];
        routeBody.innerHTML = routes.length
            ? routes
                  .map(r => {
                      const pnl = Number(r.net_profit || 0);
                      const cls = pnl >= 0 ? "status-paid" : "status-underpaid";
                      return `
                          <tr>
                              <td><strong>${r.route_name}</strong> (${r.route_code})</td>
                              <td>${fmtMoney(r.revenue)}</td>
                              <td>${fmtMoney(r.expenses)}</td>
                              <td class="${cls}"><strong>${fmtMoney(pnl)}</strong></td>
                          </tr>
                      `;
                  })
                  .join("")
            : `<tr><td colspan="4" class="empty-state">No route financial records available.</td></tr>`;
    }

    async function loadExpenses() {
        const params = currentFilterParams();
        const qs = params.toString();
        const data = await apiFetch(`/api/expenses${qs ? `?${qs}` : ""}`);
        const expenses = data.expenses || [];
        const tbody = document.getElementById("expensesBody");

        tbody.innerHTML = expenses.length
            ? expenses
                  .map(
                      e => `
                          <tr>
                              <td>${e.expense_date}</td>
                              <td><strong>${e.category}</strong> (${e.payment_method})</td>
                              <td>${e.plate_number || "General"}${e.route_name ? ` • ${e.route_name}` : ""}</td>
                              <td>${fmtMoney(e.amount)}</td>
                              <td>${e.description || e.receipt_ref || "—"}</td>
                          </tr>
                      `
                  )
                  .join("")
            : `<tr><td colspan="5" class="empty-state">No expenses recorded for this selection.</td></tr>`;
    }

    async function refreshReconciliationPreview() {
        const params = new URLSearchParams();
        const dateVal = document.getElementById("reconDate")?.value;
        const vehicleId = document.getElementById("reconVehicle")?.value;
        const routeId = document.getElementById("reconRoute")?.value;

        if (dateVal) params.set("date", dateVal);
        if (vehicleId) params.set("vehicle_id", vehicleId);
        if (routeId) params.set("route_id", routeId);

        const data = await apiFetch(`/api/reconciliations/preview?${params.toString()}`);
        const p = data.preview || {};

        document.getElementById("reconBaselineBox").textContent =
            `Expected: ${fmtMoney(p.expected_fare_total)} | ` +
            `Recorded Cash: ${fmtMoney(p.recorded_cash_total)} | ` +
            `Verified M-Pesa: ${fmtMoney(p.verified_mpesa_total)}`;

        const mpesaInput = document.getElementById("verifiedMpesaInput");
        if (mpesaInput) {
            mpesaInput.value = Number(p.verified_mpesa_total || 0).toFixed(2);
        }
    }

    async function loadReconciliations() {
        const data = await apiFetch("/api/reconciliations");
        const rows = data.reconciliations || [];
        const tbody = document.getElementById("reconciliationsBody");

        tbody.innerHTML = rows.length
            ? rows
                  .map(rec => {
                      const variance = Number(rec.variance_amount || 0);
                      const vClass =
                          variance < 0
                              ? "status-underpaid"
                              : variance > 0
                                  ? "status-paid"
                                  : "";
                      const totalAccounted =
                          Number(rec.actual_cash_remitted || 0) +
                          Number(rec.verified_mpesa_total || 0);

                      return `
                          <tr>
                              <td><strong>${rec.reconciliation_code}</strong><br><small>${rec.reconciliation_date}</small></td>
                              <td>${rec.plate_number || "All"}</td>
                              <td>${fmtMoney(rec.expected_fare_total)}</td>
                              <td>${fmtMoney(totalAccounted)}</td>
                              <td class="${vClass}"><strong>${fmtMoney(variance)}</strong></td>
                              <td>${rec.status}</td>
                          </tr>
                      `;
                  })
                  .join("")
            : `<tr><td colspan="6" class="empty-state">No reconciliations recorded yet.</td></tr>`;
    }

    async function downloadCsvReport() {
        const qs = currentFilterParams().toString();
        const url = `/api/reports/financial/download${qs ? `?${qs}` : ""}`;
        const token = getAuthToken();

        const res = await fetch(url, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
        });

        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.message || "Failed to download report.");
        }

        const blob = await res.blob();
        const downloadUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = downloadUrl;
        link.download = `smart-matatu-financial-report-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(downloadUrl);
    }

    function bindEvents() {
        document.querySelectorAll(".tab-btn").forEach(btn => {
            btn.addEventListener("click", () => {
                document.querySelectorAll(".tab-btn").forEach(b => {
                    b.classList.remove("active", "btn-primary");
                    b.classList.add("btn-secondary");
                });
                document.querySelectorAll(".tab-panel").forEach(p => {
                    p.classList.remove("active");
                    p.style.display = "none";
                });

                btn.classList.remove("btn-secondary");
                btn.classList.add("active", "btn-primary");

                const targetId = btn.getAttribute("data-tab");
                const panel = document.getElementById(targetId);
                if (panel) {
                    panel.classList.add("active");
                    panel.style.display = "block";
                }
            });
        });

        document.getElementById("expenseForm")?.addEventListener("submit", async e => {
            e.preventDefault();
            try {
                await apiFetch("/api/expenses", {
                    method: "POST",
                    body: JSON.stringify({
                        expense_date: document.getElementById("expDate").value,
                        category: document.getElementById("expCategory").value,
                        amount: Number(document.getElementById("expAmount").value),
                        vehicle_id: document.getElementById("expVehicle").value
                            ? Number(document.getElementById("expVehicle").value)
                            : null,
                        route_id: document.getElementById("expRoute").value
                            ? Number(document.getElementById("expRoute").value)
                            : null,
                        payment_method: document.getElementById("expPaymentMethod").value,
                        receipt_ref: document.getElementById("expReceipt").value || null,
                        description: document.getElementById("expDescription").value || null
                    })
                });
                e.target.reset();
                document.getElementById("expDate").value = new Date().toISOString().slice(0, 10);
                showAlert("Expense recorded successfully.");
                await Promise.all([loadExpenses(), loadAnalyticsAndPnl()]);
            } catch (err) {
                showAlert(err.message, "error");
            }
        });

        document.getElementById("reconciliationForm")?.addEventListener("submit", async e => {
            e.preventDefault();
            try {
                await apiFetch("/api/reconciliations", {
                    method: "POST",
                    body: JSON.stringify({
                        reconciliation_date: document.getElementById("reconDate").value,
                        vehicle_id: document.getElementById("reconVehicle").value
                            ? Number(document.getElementById("reconVehicle").value)
                            : null,
                        route_id: document.getElementById("reconRoute").value
                            ? Number(document.getElementById("reconRoute").value)
                            : null,
                        actual_cash_remitted: Number(
                            document.getElementById("actualCashInput").value
                        ),
                        verified_mpesa_total: Number(
                            document.getElementById("verifiedMpesaInput").value || 0
                        ),
                        notes: document.getElementById("reconNotes").value || null
                    })
                });
                e.target.reset();
                document.getElementById("reconDate").value = new Date().toISOString().slice(0, 10);
                showAlert("Reconciliation recorded.");
                await Promise.all([loadReconciliations(), refreshReconciliationPreview()]);
            } catch (err) {
                showAlert(err.message, "error");
            }
        });

        ["reconDate", "reconVehicle", "reconRoute"].forEach(id => {
            document.getElementById(id)?.addEventListener("change", refreshReconciliationPreview);
        });

        document.getElementById("applyFiltersBtn")?.addEventListener("click", async () => {
            try {
                await Promise.all([loadAnalyticsAndPnl(), loadExpenses()]);
            } catch (err) {
                showAlert(err.message, "error");
            }
        });

        document.getElementById("downloadCsvBtn")?.addEventListener("click", async () => {
            try {
                await downloadCsvReport();
                showAlert("Financial CSV report downloaded.");
            } catch (err) {
                showAlert(err.message, "error");
            }
        });

        document.getElementById("printPdfBtn")?.addEventListener("click", () => {
            window.print();
        });
    }

    async function init() {
        const today = new Date().toISOString().slice(0, 10);
        const expDate = document.getElementById("expDate");
        const reconDate = document.getElementById("reconDate");
        if (expDate) expDate.value = today;
        if (reconDate) reconDate.value = today;

        bindEvents();

        try {
            await populateDropdowns();
            await Promise.all([
                loadAnalyticsAndPnl(),
                loadExpenses(),
                loadReconciliations(),
                refreshReconciliationPreview()
            ]);
        } catch (err) {
            showAlert(err.message, "error");
        }
    }

    document.addEventListener("DOMContentLoaded", init);
})();