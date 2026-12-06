// ==UserScript==
// @name Magister variabelen
// @version 1.0
// @match https://newman.magister.net/*
// @run-at document-start
// @sandbox raw
// @grant none
// ==/UserScript==

(() => {

    function opslaan(data) {
        let n = 0;

        for (const les of data.Items || []) {

            if (!les.Vakken?.length) continue;

            n++;

            window["vak_" + n] =
                les.Vakken.map(v => v.Naam).join(", ");

            window["datum_" + n] =
                new Date(les.Start).toLocaleDateString("nl-NL", {
                    timeZone: "Europe/Amsterdam"
                });

            window["huiswerk_" + n] =
                new DOMParser()
                    .parseFromString(les.Inhoud || "", "text/html")
                    .body.innerText.trim();
            window["hw_" + n] = les.InfoType === 1;
        }

        // Oude overtollige variabelen opruimen
        for (let i = n + 1; i <= (window.lesAantal || 0); i++) {
            delete window["vak_" + i];
            delete window["datum_" + i];
            delete window["huiswerk_" + i];
            delete window["hw_" + i];
        }

        window.lesAantal = n;

        console.log("Magister: " + n + " lessen opgeslagen.");
    }

    // Fetch onderscheppen
    const oudeFetch = window.fetch;

    window.fetch = function (...args) {
        const resultaat = oudeFetch.apply(this, args);

        if (String(args[0]?.url || args[0]).includes("/afspraken")) {
            resultaat.then(r => r.clone().json().then(opslaan));
        }

        return resultaat;
    };

    // XMLHttpRequest onderscheppen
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

                    opslaan(data);
                } catch (e) {}
            });
        }

        return oudeSend.apply(this, args);
    };

})();
