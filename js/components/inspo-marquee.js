import { el, prefersReducedMotion } from "../lib/dom.js";

/** @typedef {import("../data/inspirations.js").Inspiration} Inspiration */

/** Multiplicateur de vitesse du défilement automatique : animations.js l'augmente quand on scrolle vite la page. */
export const marqueeSpeed = { boost: 1 };

/** Durée (en secondes) d'un tour complet de chaque rangée : la 2e va un peu plus lentement, en sens inverse. */
const LOOP_DURATIONS_S = [55, 63];
const DIRECTIONS = [1, -1];
/** Après un lancer, la vitesse retombe avec cette constante de temps (plus grande = glisse plus longtemps). */
const FRICTION_MS = 350;
const MAX_FLING_SPEED = 4000;          // px/s
const DRAG_THRESHOLD_PX = 5;           // en dessous, c'est un clic sur la carte et non un glissement
const FLING_WINDOW_MS = 100;           // la vitesse du lancer est mesurée sur ce dernier laps de temps

/**
 * @param {Inspiration} item
 * @param {boolean} duplicate  Copie visuelle (pour la boucle) : masquée aux lecteurs d'écran et au clavier.
 */
function createCard(item, duplicate) {
    const media = el("div", { className: "inspo-card-media" }, [
        item.image
            ? el("img", {
                attrs: { src: encodeURI(item.image), alt: duplicate ? "" : item.name, loading: "lazy", draggable: "false" }
            })
            : el("div", { className: "placeholder", text: "Image bientôt disponible" })
    ]);
    const body = el("div", { className: "inspo-card-body" }, [
        el("h3", { className: "inspo-card-name", text: item.name })
    ]);

    const card = el("a", {
        className: "inspo-card",
        attrs: { href: item.link, target: "_blank", rel: "noopener noreferrer", draggable: "false" }
    }, [media, body]);

    if (duplicate) {
        card.setAttribute("aria-hidden", "true");
        card.tabIndex = -1;
    }
    return card;
}

/**
 * Une rangée : elle défile toute seule, et le visiteur peut la faire défiler lui-même
 * (glisser à la souris ou au doigt, trackpad / molette horizontale, clavier). Le défilement automatique
 * se met en pause au survol et reprend ensuite ; un lancer garde son élan puis retombe à la vitesse normale.
 *
 * La liste est dupliquée dans la rangée : décaler de la moitié de sa largeur revient exactement au point de départ,
 * donc la boucle est sans coupure.
 *
 * @param {HTMLElement} row
 * @param {HTMLElement} track
 * @param {{ direction: number, loopSeconds: number }} options
 */
function createRowMotion(row, track, { direction, loopSeconds }) {
    let position = 0;          // décalage de la piste en px (toujours entre 0 et loopWidth)
    let velocity = 0;          // élan laissé par un lancer, en px/s
    let loopWidth = 0;         // largeur d'un tour
    let hovered = false;       // souris sur la section : défilement automatique en pause
    let pointerId = null;      // doigt / souris en train de glisser
    let dragging = false;
    let startX = 0;
    let lastX = 0;
    let samples = [];          // derniers points du glissement, pour calculer l'élan du lancer
    let suppressClick = false;

    const wrap = value => loopWidth ? ((value % loopWidth) + loopWidth) % loopWidth : 0;
    const render = () => { track.style.transform = `translate3d(${-position}px, 0, 0)`; };

    new ResizeObserver(() => { loopWidth = track.offsetWidth / 2; position = wrap(position); render(); }).observe(track);

    const focusInside = () => row.matches(":focus-within");

    /** @param {number} dt  secondes écoulées depuis l'image précédente */
    function update(dt) {
        if (dragging || loopWidth === 0 || focusInside()) return;
        const paused = hovered || prefersReducedMotion();
        const automatic = paused ? 0 : direction * (loopWidth / loopSeconds) * marqueeSpeed.boost;
        position = wrap(position + (automatic + velocity) * dt);
        velocity = Math.abs(velocity) < 1 ? 0 : velocity * Math.exp(-(dt * 1000) / FRICTION_MS);
        render();
    }

    // Glisser (souris, doigt, stylet). Le pointeur n'est « capturé » qu'une fois le seuil franchi, sinon un simple
    // clic sur une carte ne l'ouvrirait plus.
    row.addEventListener("pointerdown", event => {
        if (event.pointerType === "mouse" && event.button !== 0) return;
        pointerId = event.pointerId;
        dragging = false;
        startX = lastX = event.clientX;
        samples = [{ time: event.timeStamp, x: event.clientX }];
        velocity = 0;
    });

    row.addEventListener("pointermove", event => {
        if (event.pointerId !== pointerId) return;
        if (!dragging && Math.abs(event.clientX - startX) > DRAG_THRESHOLD_PX) {
            dragging = true;
            row.setPointerCapture(pointerId);
            row.classList.add("is-dragging");
        }
        if (!dragging) return;
        position = wrap(position - (event.clientX - lastX));
        lastX = event.clientX;
        samples.push({ time: event.timeStamp, x: event.clientX });
        samples = samples.filter(sample => event.timeStamp - sample.time <= FLING_WINDOW_MS);
        render();
    });

    function endDrag(event) {
        if (event.pointerId !== pointerId) return;
        pointerId = null;
        if (!dragging) return;
        dragging = false;
        row.classList.remove("is-dragging");
        const first = samples[0];
        const elapsed = first ? event.timeStamp - first.time : 0;
        if (elapsed > 0) {
            const speed = -(event.clientX - first.x) / (elapsed / 1000);
            velocity = Math.max(-MAX_FLING_SPEED, Math.min(MAX_FLING_SPEED, speed));
        }
        suppressClick = true;
        setTimeout(() => { suppressClick = false; });
    }
    row.addEventListener("pointerup", endDrag);
    row.addEventListener("pointercancel", endDrag);

    // Un glissement qui finit sur une carte ne doit pas l'ouvrir.
    row.addEventListener("click", event => {
        if (!suppressClick) return;
        event.preventDefault();
        event.stopPropagation();
    }, true);

    // Trackpad ou molette horizontale (les gestes verticaux continuent de faire défiler la page).
    row.addEventListener("wheel", event => {
        if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
        event.preventDefault();
        velocity = 0;
        position = wrap(position + event.deltaX);
        render();
    }, { passive: false });

    // Clavier : une carte qui reçoit le focus est ramenée dans l'écran. Seules les cartes de la première copie sont
    // atteignables au clavier (les autres sont des doublons masqués) : on décale donc la piste jusqu'à celle-là,
    // sans boucler. Tant que le focus est dans la rangée, elle reste immobile.
    row.addEventListener("focusin", event => {
        const card = /** @type {HTMLElement} */ (event.target).closest(".inspo-card");
        if (!card || loopWidth === 0) return;
        const rect = card.getBoundingClientRect();
        const margin = 24;
        let shift = 0;
        if (rect.left < margin) shift = rect.left - margin;
        else if (rect.right > window.innerWidth - margin) shift = rect.right - (window.innerWidth - margin);
        velocity = 0;
        position += shift;
        render();
    });

    row.addEventListener("dragstart", event => event.preventDefault());

    return {
        update,
        setHovered(value) { hovered = value; }
    };
}

/**
 * Section « inspo » : deux rangées de cartes qui défilent en sens inverse.
 * Chaque rangée contient sa liste quatre fois (deux passes de deux répétitions) : les répétitions suffisent à
 * dépasser la largeur d'un grand écran, et la moitié de la piste correspond exactement à un tour.
 *
 * @param {HTMLElement} root
 * @param {Inspiration[]} inspirations
 */
export function initInspoMarquee(root, inspirations) {
    const half = Math.ceil(inspirations.length / 2);
    const REPEATS = 2;

    const motions = [inspirations.slice(0, half), inspirations.slice(half)].map((items, index) => {
        const track = el("div", { className: "inspo-track" });
        for (let pass = 0; pass < 2; pass++) {
            for (let repeat = 0; repeat < REPEATS; repeat++) {
                items.forEach(item => track.append(createCard(item, pass > 0 || repeat > 0)));
            }
        }
        const row = el("div", { className: "inspo-row" }, [track]);
        root.append(row);
        return createRowMotion(row, track, { direction: DIRECTIONS[index], loopSeconds: LOOP_DURATIONS_S[index] });
    });

    // Le défilement automatique est en pause quand une souris survole la section (les doigts ne comptent pas).
    root.addEventListener("pointerenter", event => { if (event.pointerType === "mouse") motions.forEach(m => m.setHovered(true)); });
    root.addEventListener("pointerleave", () => motions.forEach(m => m.setHovered(false)));

    // Une seule boucle d'animation pour les deux rangées, arrêtée quand la section n'est pas visible.
    let frameId = 0;
    let last = 0;
    function tick(now) {
        const dt = Math.min((now - last) / 1000, 0.05);
        last = now;
        motions.forEach(motion => motion.update(dt));
        frameId = requestAnimationFrame(tick);
    }
    new IntersectionObserver(([entry]) => {
        cancelAnimationFrame(frameId);
        if (entry.isIntersecting) {
            last = performance.now();
            frameId = requestAnimationFrame(tick);
        }
    }).observe(root);
}
