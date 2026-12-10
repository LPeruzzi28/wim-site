import { prefersReducedMotion, requireById } from "../lib/dom.js";
import { scrollLock } from "./smooth-scroll.js";

/** Durée minimale d'affichage : évite un éclair quand tout est déjà en cache. */
const MIN_VISIBLE_MS = 900;
/** Au-delà, on affiche le site même si une ressource traîne (réseau lent, vidéo bloquée…). */
const MAX_WAIT_MS = 8000;
/** Durée du rideau (doit correspondre à la transition de .loader dans loader.css). */
const EXIT_MS = 900;
/** Le hero démarre pendant que le rideau finit de se lever. */
const INTRO_OVERLAP_MS = 450;
/** Vitesse des vagues du liquide, en largeurs de motif par seconde. */
const WAVE_SPEED = 0.45;
/** Pause une fois le mot plein, avant que le rideau se lève. */
const HOLD_FULL_MS = 350;
/** Constante de temps du compteur : plus elle est petite, plus il suit vite l'avancement réel. */
const COUNTER_SMOOTHING_MS = 140;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Les polices du site (Archivo, deux graisses utilisées) sont-elles prêtes ? */
function fontsReady() {
    if (!document.fonts) return Promise.resolve();
    return Promise.all([
        document.fonts.load("500 1em Archivo"),
        document.fonts.load("800 1em Archivo")
    ]).then(() => document.fonts.ready);
}

/** Tous les fichiers de la page (feuilles de style, scripts, images immédiates) sont-ils arrivés ? */
function pageLoaded() {
    if (document.readyState === "complete") return Promise.resolve();
    return new Promise(resolve => window.addEventListener("load", resolve, { once: true }));
}

/** La première image de la vidéo du hero est-elle prête ? (Avec « moins d'animations », seule l'image d'aperçu compte.) */
function heroVideoReady() {
    const video = document.querySelector(".hero-video--lead");
    if (!video || prefersReducedMotion() || video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return Promise.resolve();
    return new Promise(resolve => {
        video.addEventListener("loadeddata", resolve, { once: true });
        video.addEventListener("error", resolve, { once: true });
    });
}

/**
 * Écran de chargement : reste affiché jusqu'à ce que les polices, la page et la vidéo du hero soient prêtes,
 * puis lève le rideau. À appeler après initSmoothScroll (il bloque le défilement pendant le chargement).
 *
 * @returns {{ introReady: Promise<void> }}  Se résout quand le hero peut lancer son animation d'entrée.
 */
export function initLoader() {
    const loader = document.getElementById("loader");
    if (!loader) return { introReady: Promise.resolve() };

    const count = requireById("loader-count");
    const liquid = /** @type {HTMLElement} */ (loader.querySelector(".loader-word-fill"));
    const reduced = prefersReducedMotion();

    const background = [...document.body.children].filter(node => node !== loader && node.tagName !== "SCRIPT");
    background.forEach(node => { node.inert = true; });
    scrollLock.lock();

    const tasks = [fontsReady(), pageLoaded(), heroVideoReady()];
    let completed = 0;
    tasks.forEach(task => task.catch(() => { /* une ressource en échec ne doit pas bloquer l'affichage */ }).then(() => { completed++; }));

    let finished = false;
    const startedAt = performance.now();
    Promise.race([Promise.all(tasks.map(task => task.catch(() => {}))), delay(MAX_WAIT_MS)])
        .then(() => delay(reduced ? 0 : Math.max(0, MIN_VISIBLE_MS - (performance.now() - startedAt))))
        .then(() => { finished = true; });

    /** @type {(value?: void) => void} */
    let releaseIntro = () => {};
    const introReady = new Promise(resolve => { releaseIntro = resolve; });

    let exiting = false;
    function exit() {
        loader.classList.add("is-done");
        scrollLock.unlock();
        background.forEach(node => { node.inert = false; });
        setTimeout(releaseIntro, reduced ? 0 : INTRO_OVERLAP_MS);
        setTimeout(() => { stopped = true; loader.remove(); }, reduced ? 400 : EXIT_MS + 100);
    }

    let shown = 0;
    let last = startedAt;
    let stopped = false;
    function frame(now) {
        if (stopped) return;
        const elapsed = now - startedAt;
        // Avancement réel (1/3 par tâche terminée) + une lente progression jusqu'à la prochaine tâche,
        // pour que le liquide ne reste jamais figé.
        const creep = Math.min(elapsed / 3000, 0.9);
        const target = finished ? 1 : Math.min((completed + creep) / tasks.length, 0.97);

        shown += (target - shown) * (1 - Math.exp(-(now - last) / COUNTER_SMOOTHING_MS));
        last = now;

        const full = finished && shown > 0.995;
        const level = full ? 1 : shown;
        count.firstChild.nodeValue = String(full ? 100 : Math.floor(shown * 100));
        liquid.style.setProperty("--level", level.toFixed(4));
        if (!reduced) liquid.style.setProperty("--wave", ((now / 1000) * WAVE_SPEED).toFixed(3));

        if (full && !exiting) {
            exiting = true;
            setTimeout(exit, reduced ? 0 : HOLD_FULL_MS);   // le mot reste plein un instant, les vagues continuent
        }
        requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);

    return { introReady };
}
