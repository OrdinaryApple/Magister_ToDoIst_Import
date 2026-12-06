
// ==UserScript==
// @name         Magister -> Todoist
// @version      1.3
// @description  Automatically synchronizes Magister homework with Todoist
// @match        *.magister.net/*
// @run-at       document-start
// @sandbox      raw
// @grant        none
// ==/UserScript==

(() => {
    "use strict";

    // ==========================================
    // CONFIGURATION
    // ==========================================

    const TODOIST_TOKEN = "5a5fbf12fae119bfb6eaab80d0a39203903d3ebd";

    const TODOIST_API = "https://api.todoist.com/api/v1";

    const TODOIST_PROJECT_NAME = "Persoonlijk";
    const TODOIST_SECTION_NAME = "huiswerk";
    const TODOIST_LABEL_NAME = "huiswerk";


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

            if (!les.Vakken?.length || les.InfoType !== 1 || les.Afgerond !== false) continue;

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

            // Save original Magister variables

            window["vak_" + n] = vak;

            window["datum_" + n] =
                isoDate
                    ? date.toLocaleDateString("nl-NL", {
                        timeZone: "Europe/Amsterdam"
                    })
                    : "";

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

        console.log(
            `Magister: ${n} lessons saved, ${homeworkTasks.length} with homework.`
        );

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


    // Get all pages from a Todoist endpoint

    async function getAllTodoistItems(path, extraParams = {}) {

        const items = [];
        let cursor = null;

        do {
            const params = new URLSearchParams({
                limit: "200"
            });

            for (const [key, value] of Object.entries(extraParams)) {
                if (value !== undefined && value !== null) {
                    params.set(key, value);
                }
            }

            if (cursor) {
                params.set("cursor", cursor);
            }

            const data = await todoistRequest(
                `${path}?${params.toString()}`
            );

            if (!Array.isArray(data.results)) {
                throw new Error(`Unexpected response from ${path}`);
            }

            items.push(...data.results);

            cursor = data.next_cursor || null;

        } while (cursor);

        return items;
    }


    // ==========================================
    // FIND TODOIST PROJECT, SECTION AND LABEL
    // ==========================================

    function normalizeName(name) {
        return String(name || "")
            .trim()
            .toLocaleLowerCase("nl-NL");
    }


    async function getTodoistDestination() {

        console.log("Todoist: Finding destination...");


        // Find project

        const projects = await getAllTodoistItems("/projects");

        const project = projects.find(
            p => normalizeName(p.name) ===
                 normalizeName(TODOIST_PROJECT_NAME)
        );

        if (!project) {
            throw new Error(
                `Project "${TODOIST_PROJECT_NAME}" not found.`
            );
        }


        // Find section inside project

        const sections = await getAllTodoistItems("/sections", {
            project_id: project.id
        });

        const section = sections.find(
            s => normalizeName(s.name) ===
                 normalizeName(TODOIST_SECTION_NAME)
        );

        if (!section) {
            throw new Error(
                `Section "${TODOIST_SECTION_NAME}" not found in "${TODOIST_PROJECT_NAME}".`
            );
        }


        // Find label

        const labels = await getAllTodoistItems("/labels");

        // Prefer an exact name match
        let label = labels.find(
            l => l.name === TODOIST_LABEL_NAME
        );

        // Otherwise accept a case-insensitive match
        if (!label) {
            label = labels.find(
                l => normalizeName(l.name) ===
                     normalizeName(TODOIST_LABEL_NAME)
            );
        }

        // Create label if it doesn't exist

        if (!label) {
            console.log("Todoist: Creating label...");

            label = await todoistRequest("/labels", {
                method: "POST",
                body: JSON.stringify({
                    name: TODOIST_LABEL_NAME
                })
            });
        }


        console.log("Todoist: Destination found.");

        return {
            project_id: project.id,
            section_id: section.id,
            label_name: label.name
        };
    }


    // ==========================================
    // DUPLICATE DETECTION
    // ==========================================

    function taskKey(content, date) {

        const name = normalizeName(content);

        if (!name || !date) return "";

        return `${name}|${date}`;
    }


    // ==========================================
    // TODOIST SYNCHRONIZATION
    // ==========================================

    async function syncTodoist(items) {

        console.log("Todoist: Starting synchronization...");

        if (!items.length) return;

        // Find project, section and label

        const destination = await getTodoistDestination();


        // Retrieve all active tasks

        console.log("Todoist: Retrieving existing tasks...");

        const existingTasks = await getAllTodoistItems("/tasks");

        const existing = new Set(
            existingTasks
                .map(task =>
                    taskKey(task.content, task.due?.date)
                )
                .filter(Boolean)
        );


        // Process homework

        let created = 0;
        let skipped = 0;

        for (const item of items) {

            const key = taskKey(item.content, item.date);


            // Skip existing tasks

            if (existing.has(key)) {
                skipped++;

                console.log(
                    "Todoist: Already exists:",
                    item.content,
                    item.date
                );

                continue;
            }


            // Create new task

            const payload = {
                content: item.content,
                description: item.description,

                due_date: item.date,

                project_id: destination.project_id,
                section_id: destination.section_id,

                labels: [destination.label_name]
            };

            await todoistRequest("/tasks", {
                method: "POST",
                body: JSON.stringify(payload)
            });


            // Register locally to prevent duplicates
            // within this same synchronization

            existing.add(key);

            created++;

            console.log(
                "Todoist: Created:",
                item.content,
                item.date
            );
        }


        console.log(
            `Todoist: Finished. ${created} created, ${skipped} skipped.`
        );
    }


    // ==========================================
    // SYNCHRONIZATION QUEUE
    // ==========================================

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

        // Prevent identical requests from running twice

        if (
            pendingSyncs.has(fingerprint) ||
            completedSyncs.has(fingerprint)
        ) {
            return;
        }

        pendingSyncs.add(fingerprint);


        // Run synchronizations sequentially

        syncQueue = syncQueue.then(async () => {

            try {
                await syncTodoist(items);

                completedSyncs.add(fingerprint);

            } catch (error) {
                console.error(
                    "Todoist synchronization failed:",
                    error
                );

            } finally {
                pendingSyncs.delete(fingerprint);
            }
        });
    }


    // ==========================================
    // PROCESS MAGISTER RESPONSE
    // ==========================================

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
                    console.warn(
                        "Magister fetch processing error:",
                        error
                    );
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
                    console.warn(
                        "Magister XHR processing error:",
                        error
                    );
                }
            });
        }

        return oudeSend.apply(this, args);
    };


    console.log("Magister -> Todoist script loaded.");

})();
