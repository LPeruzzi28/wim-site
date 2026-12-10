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
/** Un lancer de pièce : durée du vol, tours complets pendant le vol (nombre entier : elle retombe côté « wim! »). */
const TOSS_MS = 1300;
const TOSS_TURNS = 4;
/** Hauteur du lancer : une part de la scène, plafonnée. */
const TOSS_HEIGHT_RATIO = 0.34;
const MAX_TOSS_HEIGHT_PX = 260;
/** Rebonds après l'atterrissage, puis pause (pièce posée, mot plein) avant que le rideau se lève. */
const BOUNCE_MS = 520;
const HOLD_MS = 260;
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
 * Écran de chargement : une pièce lancée en l'air comme un pile ou face, dont la face « wim! » se remplit de liquide
 * selon l'avancement. Il reste affiché jusqu'à ce que les polices, la page et la vidéo du hero soient prêtes ET que la
 * pièce soit retombée (côté « wim! »), puis lève le rideau. À appeler après initSmoothScroll (il bloque le défilement pendant le chargement).
 *
 * @returns {{ introReady: Promise<void> }}  Se résout quand le hero peut lancer son animation d'entrée.
 */
export function initLoader() {
    const loader = document.getElementById("loader");
    if (!loader) return { introReady: Promise.resolve() };

    const count = requireById("loader-count");
    const liquid = requireById("loader-stage").querySelector(".loader-word-fill");
    const stage = requireById("loader-stage");
    const coin = requireById("coin");
    const shadow = requireById("coin-shadow");
    const call = requireById("loader-call");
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

    function exit() {
        loader.classList.add("is-done");
        scrollLock.unlock();
        background.forEach(node => { node.inert = false; });
        setTimeout(releaseIntro, reduced ? 0 : INTRO_OVERLAP_MS);
        setTimeout(() => { stopped = true; loader.remove(); }, reduced ? 400 : EXIT_MS + 100);
    }

    let tossHeight = 0;
    new ResizeObserver(() => { tossHeight = Math.min(stage.clientHeight * TOSS_HEIGHT_RATIO, MAX_TOSS_HEIGHT_PX); }).observe(stage);

    /** Pose de la pièce : y (px, négatif = vers le haut), angle de rotation autour de l'axe horizontal, hauteur relative 0..1. */
    function placeCoin(y, angle, wobble) {
        const lift = tossHeight > 0 ? Math.min(-y / tossHeight, 1) : 0;
        coin.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0) scale(${(1 + 0.14 * lift).toFixed(3)}) rotateZ(${wobble.toFixed(2)}deg) rotateX(${angle.toFixed(1)}deg)`;
        shadow.style.transform = `scale(${(1 - 0.45 * lift).toFixed(3)})`;
        shadow.style.opacity = String(1 - 0.6 * lift);
    }

    let shown = 0;
    let last = startedAt;
    let stopped = false;
    /** @type {"toss" | "bounce" | "hold" | "done"} */
    let phase = reduced ? "hold" : "toss";
    let phaseStart = startedAt;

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
        count.firstChild.nodeValue = String(full ? 100 : Math.floor(shown * 100));
        liquid.style.setProperty("--level", (full ? 1 : shown).toFixed(4));
        if (!reduced) liquid.style.setProperty("--wave", ((now / 1000) * WAVE_SPEED).toFixed(3));

        const t = now - phaseStart;
        if (phase === "toss") {
            // Vol : trajectoire en parabole, rotation régulière, léger balancement de côté.
            const u = Math.min(t / TOSS_MS, 1);
            placeCoin(-tossHeight * 4 * u * (1 - u), TOSS_TURNS * 360 * u, 5 * Math.sin(u * Math.PI * 3));
            if (u >= 1) {
                phaseStart = now;
                if (finished) { phase = "bounce"; call.textContent = "face !"; }   // sinon : nouveau lancer
            }
        } else if (phase === "bounce") {
            const u = Math.min(t / BOUNCE_MS, 1);
            placeCoin(-tossHeight * 0.07 * (1 - u) * Math.abs(Math.sin(u * Math.PI * 2)), 0, 0);
            if (u >= 1) { phase = "hold"; phaseStart = now; }
        } else if (phase === "hold" && full && t >= (reduced ? 0 : HOLD_MS)) {
            phase = "done";
            exit();
        }
        requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);

    return { introReady };
}
