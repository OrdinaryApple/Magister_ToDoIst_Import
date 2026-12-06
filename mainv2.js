
// ==UserScript==
// @name         Magister -> Todoist
// @version      2.0
// @match        *.magister.net/*
// @run-at       document-start
// @sandbox      raw
// @grant        none
// ==/UserScript==

(() => {

    // ==========================================
    // CONFIGURATION
    // ==========================================

    const TODOIST_TOKEN = "PASTE_YOUR_API_TOKEN_HERE";

    // null = Todoist Inbox
    const TODOIST_PROJECT_ID = null;

    const TODOIST_API = "https://api.todoist.com/api/v1";


    // ==========================================
    // DATE HANDLING
    // ==========================================

    function isoDatumAmsterdam(date) {
        if (isNaN(date.getTime())) return "";

        const parts = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Europe/Amsterdam",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        }).formatToParts(date);

        const p = Object.fromEntries(
            parts.map(x => [x.type, x.value])
        );

        return `${p.year}-${p.month}-${p.day}`;
    }


    // ==========================================
    // MAGISTER DATA
    // ==========================================

    function opslaan(data) {
        let n = 0;
        const homeworkTasks = [];

        for (const les of data.Items || []) {

            if (!les.Vakken?.length) continue;

            n++;

            const vak = les.Vakken
                .map(v => v.Naam)
                .filter(Boolean)
                .join(", ");

            const date = new Date(les.Start);
            const isoDate = isoDatumAmsterdam(date);

            const huiswerk = new DOMParser()
                .parseFromString(les.Inhoud || "", "text/html")
                .body.innerText.trim();

            window["vak_" + n] = vak;

            window["datum_" + n] =
                date.toLocaleDateString("nl-NL", {
                    timeZone: "Europe/Amsterdam"
                });

            window["datumISO_" + n] = isoDate;
            window["huiswerk_" + n] = huiswerk;
            window["hw_" + n] = les.InfoType === 1;

            // Prepare Todoist task
            if (les.InfoType === 1 && vak && isoDate) {
                homeworkTasks.push({
                    content: vak,
                    description: huiswerk,
                    date: isoDate
                });
            }
        }

        // Remove old variables
        for (let i = n + 1; i <= (window.lesAantal || 0); i++) {
            delete window["vak_" + i];
            delete window["datum_" + i];
            delete window["datumISO_" + i];
            delete window["huiswerk_" + i];
            delete window["hw_" + i];
        }

        window.lesAantal = n;

        console.log("Magister: " + n + " lessen opgeslagen.");

        return homeworkTasks;
    }


    // ==========================================
    // TODOIST API
    // ==========================================

    async function todoistRequest(path, options = {}) {

        const response = await window.fetch(
            TODOIST_API + path,
            {
                ...options,
                headers: {
                    "Authorization": `Bearer ${TODOIST_TOKEN}`,
                    "Content-Type": "application/json",
                    ...(options.headers || {})
                }
            }
        );

        if (!response.ok) {
            const error = await response.text();

            throw new Error(
                `Todoist API ${response.status}: ${error}`
            );
        }

        if (response.status === 204) return null;

        return response.json();
    }


    // Get all active tasks, including additional pages
    async function getAllTodoistTasks() {

        const tasks = [];
        let cursor = null;

        do {
            const params = new URLSearchParams({
                limit: "200"
            });

            if (cursor) {
                params.set("cursor", cursor);
            }

            const data = await todoistRequest(
                `/tasks?${params}`
            );

            tasks.push(...data.results);

            cursor = data.next_cursor;

        } while (cursor);

        return tasks;
    }


    // Normalize names before comparing
    function taskKey(content, date) {

        const name = String(content || "")
            .trim()
            .replace(/\s+/g, " ")
            .toLocaleLowerCase("nl-NL");

        if (!name || !date) return "";

        return `${name}|${date}`;
    }


    // ==========================================
    // SYNCHRONIZATION
    // ==========================================

    async function syncTodoist(items) {

        console.log("Todoist: Checking existing tasks...");

        const existingTasks = await getAllTodoistTasks();

        const existing = new Set(
            existingTasks
                .map(task =>
                    taskKey(task.content, task.due?.date)
                )
                .filter(Boolean)
        );

        let created = 0;
        let skipped = 0;

        for (const item of items) {

            const key = taskKey(item.content, item.date);

            // Task already exists
            if (existing.has(key)) {
                skipped++;
                continue;
            }

            const payload = {
                content: item.content,
                due_date: item.date
            };

            if (item.description) {
                payload.description = item.description;
            }

            if (TODOIST_PROJECT_ID) {
                payload.project_id = TODOIST_PROJECT_ID;
            }

            await todoistRequest("/tasks", {
                method: "POST",
                body: JSON.stringify(payload)
            });

            // Prevent duplicates within this same sync
            existing.add(key);

            created++;

            console.log("Todoist: Created:", item.content);
        }

        console.log(
            `Todoist: ${created} created, ${skipped} already existed.`
        );
    }


    // Queue synchronizations to avoid simultaneous duplicate requests
    let syncQueue = Promise.resolve();

    const pendingSyncs = new Set();
    const completedSyncs = new Set();

    function scheduleTodoistSync(items) {

        if (!items.length) return;

        if (
            !TODOIST_TOKEN ||
            TODOIST_TOKEN === "PASTE_YOUR_API_TOKEN_HERE"
        ) {
            console.warn("Todoist: API token not configured.");
            return;
        }

        const fingerprint = JSON.stringify(items);

        if (
            pendingSyncs.has(fingerprint) ||
            completedSyncs.has(fingerprint)
        ) {
            return;
        }

        pendingSyncs.add(fingerprint);

        syncQueue = syncQueue.then(async () => {

            try {
                await syncTodoist(items);
                completedSyncs.add(fingerprint);

            } catch (error) {
                console.error("Todoist synchronization failed:", error);

            } finally {
                pendingSyncs.delete(fingerprint);
            }
        });
    }


    function verwerkMagister(data) {
        if (!data || !Array.isArray(data.Items)) return;

        const items = opslaan(data);

        scheduleTodoistSync(items);
    }


    // ==========================================
    // INTERCEPT MAGISTER FETCH
    // ==========================================

    const oudeFetch = window.fetch;

    window.fetch = function (...args) {

        const resultaat = oudeFetch.apply(this, args);

        const url = String(
            args[0]?.url || args[0] || ""
        );

        if (url.includes("/afspraken")) {

            resultaat
                .then(response => {
                    if (!response.ok) return;

                    return response.clone()
                        .json()
                        .then(verwerkMagister);
                })
                .catch(error => {
                    console.warn("Magister fetch error:", error);
                });
        }

        return resultaat;
    };


    // ==========================================
    // INTERCEPT MAGISTER XMLHttpRequest
    // ==========================================

    const oudeOpen = XMLHttpRequest.prototype.open;
    const oudeSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...args) {

        this.magisterUrl = url;

        return oudeOpen.call(this, method, url, ...args);
    };

    XMLHttpRequest.prototype.send = function (...args) {

        if (this.magisterUrl?.includes("/afspraken")) {

            this.addEventListener("load", () => {

                try {
                    const data = this.responseType === "json"
                        ? this.response
                        : JSON.parse(this.responseText);

                    verwerkMagister(data);

                } catch (error) {
                    console.warn("Magister XHR error:", error);
                }
            });
        }

        return oudeSend.apply(this, args);
    };

})();
