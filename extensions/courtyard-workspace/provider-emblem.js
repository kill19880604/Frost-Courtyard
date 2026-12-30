import { advanceReflection, createReflection } from './emblem-motion.js';

// All provider surfaces share one WebGL2 context and one polar light field.
// The motion table is built offline by tavern-kit/build-emblem-optics.mjs.
// All silhouettes remain vector masks, independent of reflection and pointer tilt.

const GLYPH_PATHS = {
    // The reference uses a four-point star with short, rounded ends.
    gemini: 'M10.94 .8 C11.24 -.27 12.76 -.27 13.06 .8 C14.68 6.7 17.3 9.32 23.2 10.94 C24.27 11.24 24.27 12.76 23.2 13.06 C17.3 14.68 14.68 17.3 13.06 23.2 C12.76 24.27 11.24 24.27 10.94 23.2 C9.32 17.3 6.7 14.68 .8 13.06 C-.27 12.76 -.27 11.24 .8 10.94 C6.7 9.32 9.32 6.7 10.94 .8Z',
    // Official OpenAI Blossom (viewBox 0 0 24 24)
    openai: 'M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z',
    // Official Claude Sunburst (viewBox 0 0 24 24)
    claude: 'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z',
    // Official DeepSeek Whale (viewBox 0 0 24 24)
    deepseek: 'M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z',
};

// Official corporate brand marks and wordmarks (authentic vector paths, zero invented slogans)
const BRAND_LOCKUPS = {
    gemini: {
        company: 'Google',
        markSvg: '<svg class="cw-brand-mark cw-brand-mark--google" viewBox="0 0 24 24" aria-hidden="true"><path d="M23 12.245c0-.905-.075-1.565-.236-2.25h-10.54v4.083h6.186c-.124 1.014-.797 2.542-2.294 3.569l-.021.136 3.332 2.53.23.022C21.779 18.417 23 15.593 23 12.245z" fill="#4285F4"/><path d="M12.225 23c3.03 0 5.574-.978 7.433-2.665l-3.542-2.688c-.948.648-2.22 1.1-3.891 1.1a6.745 6.745 0 01-6.386-4.572l-.132.011-3.465 2.628-.045.124C4.043 20.531 7.835 23 12.225 23z" fill="#34A853"/><path d="M5.84 14.175A6.65 6.65 0 015.463 12c0-.758.138-1.491.361-2.175l-.006-.147-3.508-2.67-.115.054A10.831 10.831 0 001 12c0 1.772.436 3.447 1.197 4.938l3.642-2.763z" fill="#FBBC05"/><path d="M12.225 5.253c2.108 0 3.529.892 4.34 1.638l3.167-3.031C17.787 2.088 15.255 1 12.225 1 7.834 1 4.043 3.469 2.197 7.062l3.63 2.763a6.77 6.77 0 016.398-4.572z" fill="#EB4335"/></svg>',
        wordmarkSvg: '<svg class="cw-brand-wordmark cw-brand-wordmark--google" viewBox="0 0 77 24" aria-hidden="true"><path d="M19.947 8.482H11.43v2.536h6.041c-.298 3.557-3.247 5.074-6.03 5.074-3.562 0-6.67-2.812-6.67-6.753 0-3.839 2.963-6.795 6.677-6.795 2.866 0 4.555 1.833 4.555 1.833l1.77-1.84S15.5 0 11.357 0C6.081 0 2 4.468 2 9.294c0 4.729 3.84 9.34 9.491 9.34 4.972 0 8.61-3.417 8.61-8.47 0-1.067-.154-1.683-.154-1.683" fill="#4285F4"/><path d="M26.96 8.997c1.719 0 3.347 1.395 3.347 3.642 0 2.199-1.621 3.633-3.355 3.633-1.905 0-3.408-1.53-3.408-3.65 0-2.075 1.485-3.625 3.416-3.625zm-.035-2.352c-3.495 0-6 2.742-6 5.94 0 3.245 2.43 6.038 6.041 6.038 3.27 0 5.948-2.508 5.948-5.968 0-3.967-3.116-6.01-5.989-6.01z" fill="#EB4335"/><path d="M40.01 8.997c1.718 0 3.347 1.395 3.347 3.642 0 2.199-1.622 3.633-3.356 3.633-1.904 0-3.407-1.53-3.407-3.65 0-2.075 1.484-3.625 3.415-3.625zm-.035-2.352c-3.496 0-6 2.742-6 5.94 0 3.245 2.43 6.038 6.04 6.038 3.27 0 5.949-2.508 5.949-5.968 0-3.967-3.116-6.01-5.99-6.01z" fill="#FBBC05"/><path d="M53.006 9c1.573 0 3.188 1.347 3.188 3.648 0 2.34-1.611 3.629-3.222 3.629-1.71 0-3.302-1.394-3.302-3.607 0-2.299 1.652-3.67 3.336-3.67zm-.232-2.349c-3.208 0-5.73 2.82-5.73 5.984 0 3.605 2.924 5.996 5.675 5.996 1.7 0 2.605-.678 3.273-1.455v1.18c0 2.067-1.25 3.304-3.137 3.304-1.824 0-2.738-1.36-3.056-2.132l-2.293.962c.813 1.726 2.451 3.527 5.368 3.527 3.19 0 5.62-2.016 5.62-6.244V7.012h-2.502v1.014c-.77-.832-1.821-1.375-3.218-1.375z" fill="#4285F4"/><path d="M69.725 8.94c1.09 0 1.875.582 2.209 1.28l-5.345 2.241c-.23-1.735 1.408-3.52 3.136-3.52zm-.104-2.303c-3.026 0-5.567 2.416-5.567 5.981 0 3.772 2.832 6.01 5.858 6.01 2.525 0 4.075-1.387 5-2.629l-2.063-1.377c-.536.833-1.43 1.648-2.925 1.648-1.678 0-2.45-.922-2.927-1.815L75 11.123l-.415-.976c-.774-1.913-2.577-3.51-4.964-3.51z" fill="#EB4335"/><path d="M60.239 18.272h2.628V.62H60.24z" fill="#34A853"/></svg>',
    },
    openai: {
        company: 'OpenAI',
        markSvg: `<svg class="cw-brand-mark cw-brand-mark--openai" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="${GLYPH_PATHS.openai}"/></svg>`,
        wordmarkSvg: '<svg class="cw-brand-wordmark cw-brand-wordmark--openai" viewBox="0 0 86 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M10.703 2C5.916 2 2 5.916 2 10.703c0 4.787 3.916 8.704 8.703 8.704 4.787 0 8.704-3.893 8.704-8.704A8.698 8.698 0 0010.703 2zm0 14.288c-2.973 0-5.367-2.442-5.367-5.585S7.73 5.12 10.703 5.12c2.974 0 5.367 2.441 5.367 5.584s-2.393 5.585-5.367 5.585zM28.206 6.835c-1.57 0-3.094.629-3.892 1.693v-1.45h-3.143V24h3.143v-6.116c.798.99 2.273 1.523 3.892 1.523 3.385 0 6.045-2.66 6.045-6.286 0-3.626-2.66-6.286-6.044-6.286zm-.531 9.84c-1.79 0-3.385-1.402-3.385-3.554s1.596-3.554 3.385-3.554c1.789 0 3.384 1.402 3.384 3.554s-1.595 3.554-3.384 3.554zM41.649 6.835c-3.433 0-6.141 2.684-6.141 6.286 0 3.602 2.37 6.286 6.237 6.286 3.167 0 5.198-1.91 5.827-4.062h-3.07c-.388.895-1.475 1.523-2.78 1.523-1.62 0-2.854-1.136-3.144-2.756h9.139V12.88c0-3.288-2.297-6.044-6.068-6.044zm-3.047 5.053c.339-1.523 1.596-2.514 3.12-2.514 1.619 0 2.852 1.064 2.997 2.514h-6.117zM56.081 6.835c-1.402 0-2.877.629-3.553 1.669V7.077h-3.143v12.088h3.143v-6.503c0-1.886 1.015-3.119 2.659-3.119 1.523 0 2.345 1.16 2.345 2.78v6.842h3.143v-7.35c0-2.997-1.838-4.98-4.594-4.98zM68.724 2.242l-6.841 16.923h3.36l1.45-3.699h7.785l1.45 3.7h3.41L72.543 2.241h-3.82zm-.943 10.42l2.805-7.084 2.78 7.084H67.78zM83.81 2.242h-3.191v16.923h3.19V2.242z"/></svg>',
    },
    claude: {
        company: 'Anthropic',
        // Official Anthropic A\ submark & ANTHROP\C wordmark (backslash replaces I)
        markSvg: '<svg class="cw-brand-mark cw-brand-mark--anthropic" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M13.827 3.52h3.603L24 20h-3.603l-6.57-16.48zm-7.258 0h3.767L16.906 20h-3.674l-1.343-3.461H5.017l-1.344 3.46H0L6.57 3.522zm4.132 9.959L8.453 7.687 6.205 13.48H10.7z"/></svg>',
        wordmarkSvg: '<svg class="cw-brand-wordmark cw-brand-wordmark--anthropic" viewBox="0 0 182 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M38.247 15.874L29.553 2.338H24.86v19.337h4.002V8.139l8.694 13.536h4.693V2.338h-4.003v13.536zm7.313-9.807h6.487v15.608h4.14V6.067h6.487v-3.73H45.56v3.73zm33.686 3.978h-9.109V2.338h-4.14v19.337h4.14v-7.9h9.109v7.9h4.14V2.338h-4.14v7.707zm13.39-3.978h5.108c2.043 0 3.12.746 3.12 2.155 0 1.408-1.077 2.154-3.12 2.154h-5.107v-4.31zm12.37 2.155c0-3.647-2.679-5.884-7.068-5.884h-9.443v19.337h4.142v-7.57h4.61l4.142 7.57h4.583l-4.586-8.146c2.302-.885 3.62-2.75 3.62-5.307zm12.686 9.91c-3.257 0-5.244-2.32-5.244-6.104 0-3.84 1.987-6.16 5.244-6.16 3.23 0 5.189 2.32 5.189 6.16 0 3.784-1.96 6.105-5.189 6.105zm0-16.132c-5.575 0-9.522 4.144-9.522 10.028 0 5.828 3.947 9.972 9.522 9.972 5.547 0 9.466-4.144 9.466-9.972C127.158 6.144 123.24 2 117.692 2zm22.59 8.929h-5.109V6.067h5.11c2.043 0 3.12.829 3.12 2.43 0 1.603-1.077 2.432-3.12 2.432zm.194-8.591h-9.445v19.337h4.142v-7.017h5.303c4.39 0 7.07-2.32 7.07-6.16 0-3.84-2.68-6.16-7.07-6.16zm35.108 12.839c-.718 1.878-2.153 2.956-4.113 2.956-3.257 0-5.244-2.32-5.244-6.105 0-3.84 1.987-6.16 5.244-6.16 1.96 0 3.395 1.077 4.113 2.955h4.388C178.896 4.68 175.667 2 171.472 2c-5.576 0-9.523 4.144-9.523 10.028 0 5.828 3.947 9.972 9.522 9.972 4.223 0 7.453-2.707 8.529-6.823h-4.416zm-26.39-12.84l7.705 19.338h4.225L153.42 2.338h-4.225zM9.277 14.024l2.636-6.796 2.637 6.796H9.276zm.428-11.685L2 21.675h4.307l1.576-4.06h8.06l1.575 4.06h4.307L14.121 2.338H9.704z"/></svg>',
    },
    deepseek: {
        company: 'DeepSeek',
        markSvg: `<svg class="cw-brand-mark cw-brand-mark--deepseek" viewBox="0 0 24 24" aria-hidden="true"><path d="${GLYPH_PATHS.deepseek}" fill="#4D6BFE"/></svg>`,
        wordmarkSvg: '<svg class="cw-brand-wordmark cw-brand-wordmark--deepseek" viewBox="0 0 131 24" fill="#4D6BFE" fill-rule="evenodd" aria-hidden="true"><path d="M117.986 0h-3.21v19.404h3.21V0zM8.7 5.215h1.83v2.838H8.7c-1.135 0-2.28.282-3.019 1.068-.738.785-1.016 1.99-1.016 3.194s.267 2.408 1.016 3.193c.75.786 1.884 1.068 3.018 1.068 1.135 0 2.28-.282 3.018-1.068.739-.785 1.017-1.99 1.017-3.193V.649h3.21v18.755h-3.21V18.21h-.589a3.498 3.498 0 01-.192.199c-.803.733-2.034.995-3.243.995-1.894 0-3.788-.472-5.03-1.78C2.44 16.314 2 14.303 2 12.303c0-2 .45-4 1.68-5.32 1.242-1.308 3.136-1.77 5.02-1.77zM57.564 18.9h-1.83v-2.837h1.83c1.134 0 2.28-.283 3.017-1.068.739-.785 1.017-1.99 1.017-3.194s-.267-2.408-1.017-3.194c-.749-.785-1.883-1.068-3.017-1.068s-2.28.283-3.018 1.068c-.738.786-1.017 1.99-1.017 3.194v11.655h-3.21V4.712h3.21v1.194h.59a3.42 3.42 0 01.186-.194l.005-.005c.803-.733 2.034-.995 3.243-.995 1.895 0 3.788.471 5.03 1.78 1.241 1.31 1.68 3.32 1.68 5.32 0 2-.45 4-1.68 5.319-1.23 1.32-3.135 1.77-5.019 1.77zM32.05 13.204v-1.14c0-2.064-.46-4.137-1.754-5.498-1.285-1.362-3.264-1.843-5.223-1.843-1.958 0-3.928.492-5.222 1.843-1.295 1.35-1.755 3.434-1.755 5.497 0 2.063.47 4.136 1.755 5.498 1.284 1.36 3.264 1.843 5.222 1.843 1.959 0 3.938-.493 5.223-1.843.663-.692 1.102-1.582 1.38-2.566h-3.168a5.026 5.026 0 01-.3.367c-.77.816-1.958 1.11-3.135 1.11-1.177 0-2.365-.304-3.136-1.11-.77-.807-1.048-2.063-1.048-3.299 0-1.236.278-2.482 1.049-3.298.77-.817 1.958-1.11 3.135-1.11 1.177 0 2.365.293 3.136 1.11.535.565.834 1.34.963 2.167H23.5v2.272h8.55zM48.168 12.063v1.141h-8.55v-2.272h5.671c-.129-.827-.428-1.602-.963-2.167-.77-.817-1.959-1.11-3.136-1.11s-2.365.293-3.136 1.11c-.77.816-1.049 2.063-1.049 3.298 0 1.236.279 2.492 1.05 3.299.77.806 1.958 1.11 3.135 1.11 1.177 0 2.365-.294 3.136-1.11.107-.116.203-.241.299-.367h3.168c-.278.985-.717 1.874-1.38 2.566-1.285 1.35-3.264 1.843-5.223 1.843s-3.938-.482-5.222-1.843c-1.285-1.362-1.756-3.435-1.756-5.498s.46-4.147 1.755-5.497c1.296-1.351 3.264-1.843 5.223-1.843s3.938.481 5.222 1.843c1.296 1.36 1.756 3.434 1.756 5.497zM78.635 18.315c-1.284.806-3.263 1.089-5.222 1.089-1.958 0-3.917-.294-5.212-1.09-1.295-.795-1.755-2.03-1.755-3.246h3.767c0 .472.225.953.824 1.257.6.304 1.54.419 2.462.419.92 0 1.851-.115 2.46-.42.611-.303.825-.784.825-1.256 0-.47-.214-.952-.824-1.256-.61-.304-1.627-.419-2.547-.419-1.777 0-3.563-.293-4.73-1.09-1.167-.795-1.584-2.03-1.584-3.245 0-1.215.417-2.44 1.584-3.246 1.167-.807 2.953-1.09 4.73-1.09 1.776 0 3.564.294 4.73 1.09 1.167.795 1.584 2.031 1.584 3.246h-3.264c0-.471-.203-.942-.749-1.257-.546-.303-1.391-.419-2.226-.419s-1.68.105-2.226.42c-.556.303-.75.785-.75 1.256 0 .47.204.942.75 1.256.545.304 1.316.42 2.151.42 1.959 0 3.938.292 5.222 1.088 1.295.796 1.756 2.032 1.756 3.246 0 1.215-.471 2.44-1.756 3.247zM96.507 12.063v1.141h-8.55v-2.272h5.672c-.129-.827-.429-1.602-.963-2.167-.771-.817-1.959-1.11-3.136-1.11s-2.366.293-3.136 1.11c-.77.816-1.048 2.063-1.048 3.298 0 1.236.278 2.492 1.048 3.299.77.806 1.959 1.11 3.135 1.11 1.178 0 2.366-.294 3.137-1.11.106-.116.203-.241.3-.367h3.167c-.279.985-.717 1.874-1.38 2.566-1.284 1.35-3.265 1.843-5.224 1.843-1.957 0-3.938-.482-5.222-1.843-1.284-1.362-1.754-3.435-1.754-5.498s.46-4.147 1.754-5.497c1.296-1.351 3.265-1.843 5.222-1.843 1.96 0 3.94.481 5.224 1.843 1.294 1.36 1.754 3.434 1.754 5.497zM112.624 13.204v-1.14c0-2.064-.46-4.137-1.754-5.498-1.285-1.362-3.265-1.843-5.223-1.843-1.959 0-3.928.492-5.222 1.843-1.296 1.35-1.756 3.434-1.756 5.497 0 2.063.471 4.136 1.756 5.498 1.284 1.36 3.263 1.843 5.222 1.843 1.958 0 3.938-.493 5.223-1.843.663-.692 1.102-1.582 1.38-2.566h-3.168l-.012.016c-.093.12-.185.24-.288.35-.77.817-1.957 1.11-3.135 1.11-1.177 0-2.365-.303-3.136-1.11-.77-.806-1.049-2.062-1.049-3.298 0-1.236.279-2.482 1.049-3.298.771-.817 1.959-1.11 3.136-1.11 1.178 0 2.365.293 3.135 1.11.536.565.836 1.34.964 2.167h-5.672v2.272h8.55zM128.73 19.404l-5.264-7.78 5.264-6.252h-3.97l-5.265 6.251 5.265 7.78h3.97z"/></svg>',
    },
};

const PROVIDERS = {
    gemini: {
        id: 0,
        key: 'gemini',
        name: 'Gemini',
        company: 'Google',
        glyphScale: 0.451,
        poolTint: [0.22, 0.232, 0.258],
        rimTint: [0.995, 0.998, 1.0],
        c1: [0.08, 0.44, 1.0],
        c2: [1.0, 0.87, 0.15],
        c3: [1.0, 0.41, 0.23],
        fallback: ['#2c3038', '#1a70ff', '#ffd62e'],
    },
    openai: {
        id: 1,
        key: 'openai',
        name: 'ChatGPT',
        company: 'OpenAI',
        glyphScale: 0.57,
        poolTint: [0.21, 0.236, 0.246],
        rimTint: [0.99, 1.0, 1.0],
        // Frost Courtyard OpenAI contrast: celadon #509296 x warm ivory-peach #FFFBF8 / #FFE0C8
        c1: [0.26, 0.74, 0.76],
        c2: [1.0, 0.985, 0.97],
        c3: [1.0, 0.84, 0.72],
        fallback: ['#2a3136', '#509296', '#fffbf8'],
    },
    claude: {
        id: 2,
        key: 'claude',
        name: 'Claude',
        company: 'Anthropic',
        glyphScale: 0.58,
        poolTint: [0.236, 0.222, 0.222],
        rimTint: [1.0, 0.995, 0.988],
        // Frost Courtyard Claude contrast: apricot #FB9966 x twilight indigo #606DA1
        c1: [0.985, 0.60, 0.40],
        c2: [1.0, 0.84, 0.56],
        c3: [0.44, 0.52, 0.84],
        fallback: ['#332d2d', '#fb9966', '#606da1'],
    },
    deepseek: {
        id: 3,
        key: 'deepseek',
        name: 'DeepSeek',
        company: 'DeepSeek',
        glyphScale: 0.61,
        poolTint: [0.21, 0.226, 0.264],
        rimTint: [0.99, 0.998, 1.0],
        // Frost Courtyard DeepSeek contrast: cobalt #4D6BFE x mint #B8DED0 x warm cream #E6E3C5
        c1: [0.30, 0.44, 1.0],
        c2: [0.68, 0.89, 0.82],
        c3: [0.94, 0.92, 0.76],
        fallback: ['#2a303d', '#4d6bfe', '#b8ded0'],
    },
};

const PROVIDER_LIST = [PROVIDERS.gemini, PROVIDERS.openai, PROVIDERS.claude, PROVIDERS.deepseek];

const VS = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uMask, uOptics;
uniform float uTime, uSpin, uTargetSize, uGlyphScale;
uniform int uMode;
uniform vec2 uTilt, uImpulse;
uniform vec3 uPoolTint, uRimTint, uC1, uC2, uC3;

// Polar light measurements. One revolution of the lookup coordinates is
// independent of the stationary vector glyph and of the 8 s colour wave.
const vec2 atlasSize = vec2(2560., 2320.);
vec3 glassAt(vec2 local, float frame) {
    vec2 cell = vec2(mod(frame, 16.), floor(frame / 16.)) * vec2(160., 48.);
    return texture(uOptics, (cell + local) / atlasSize).rgb;
}
vec3 spectrum(vec2 p, float frame) {
    float n = mod(frame, 240.);
    vec2 cell = vec2(mod(n, 64.), floor(n / 64.)) * 40.;
    return texture(uOptics, (cell + vec2(20., 2180.) + clamp(p, -1., 1.) * 18.59) / atlasSize).rgb;
}

vec3 evalOpticalCaustic(vec2 p, float r, vec2 frames, float f) {
    // Bend the reflection under the pointer. Keep the outer silhouette circular.
    vec2 bend = vec2(1., -1.) * (uTilt * .235 + uImpulse * .034);
    vec2 q = p - bend * max(0., 1. - r*r);
    float angle = atan(q.y, q.x + 1e-7) - uSpin - .64 * uTilt.x + .16 * uTilt.y;
    float radius = length(q) * 175.;
    float radial = radius <= 149. ? radius * (21./149.) : 21. + radius - 149.;
    vec2 coords = vec2(2.5 + fract(angle * 0.159154943) * 156., 0.5 + min(47., radial));
    vec3 col = mix(glassAt(coords, frames.x), glassAt(coords, frames.y), f);
    vec3 tint = mix(uPoolTint / vec3(.22, .232, .258), uRimTint, smoothstep(.84, .9, r));
    // A small specular boost keeps the thin prism visible at toolbar sizes.
    float small = 1. - smoothstep(38., 110., uTargetSize);
    float edge = smoothstep(.862, .92, r);
    float luma = dot(col, vec3(.2126, .7152, .0722));
    col += (col - luma) * (.08 + edge * (.45 + small * .42));
    col += (col - .5) * edge * (.055 + small * .095);
    float glint = max(0., dot(p, uTilt * vec2(1., -1.)));
    col += vec3(.19, .21, .24) * glint * glint * smoothstep(.56, .94, r);
    return clamp(col * mix(vec3(1.), tint, .55), 0., 1.);
}

vec3 markColor(vec2 uv, vec2 frames, float f) {
    vec3 wave = mix(spectrum(uv, frames.x), spectrum(uv, frames.y), f);
    if (uMode == 0) return wave;
    // Transfer the moving warm/cool boundary to each provider's palette.
    float warm = clamp(wave.r - wave.b, 0., 1.);
    float cool = clamp(wave.b - wave.r, 0., 1.);
    float amber = smoothstep(.32, .94, wave.g);
    if (uMode == 1) return mix(mix(uC2, uC3, warm * (1. - .72 * amber)), uC1, cool);
    if (uMode == 2) return mix(mix(vec3(1., .97, .93), mix(uC1, uC2, amber), warm), uC3, cool);
    return mix(mix(vec3(.96, .985, 1.), mix(uC3, uC2, amber), warm), uC1, cool);
}

vec4 shadeSample(vec2 uv, vec2 frames, float f) {
    vec2 p = vec2(uv.x - .49875, .50125 - uv.y) / .4375;
    float r = length(p);
    float px = 1. / (.4375 * uTargetSize);
    float edge = 1. - smoothstep(1. - .42 * px, 1. + .42 * px, r);
    if (edge <= 0.) return vec4(0.);
    vec3 glass = evalOpticalCaustic(p, r, frames, f);
    float small = 1. - smoothstep(38., 86., uTargetSize);
    vec2 xy = (p - (uMode == 0 ? vec2(.008, 0.) : vec2(0.))) / (uGlyphScale * (1. + .025 * small));
    vec2 maskUV = .5 + .42 * xy;
    float level = max(0., log2(512. * .42 * px / uGlyphScale) - .75);
    float mask = textureLod(uMask, maskUV, level).a;
    float shadow = textureLod(uMask, maskUV - vec2(0., .022), level + 2.5).a;
    glass *= 1. - (uMode == 0 ? .065 : .16) * shadow;
    if (mask > .001) {
        float fine = (uMode == 1 || uMode == 2) ? small : 0.;
        mask = smoothstep(.035, .965 - .24 * fine, mask);
        glass = mix(glass, markColor(xy, frames, f), mask);
    }
    return vec4(glass * edge, edge);
}
void main() {
    float n = mod(uTime * 30., 720.);
    vec2 frames = vec2(floor(n), mod(floor(n) + 1., 720.));
    float f = fract(n);
    vec2 d = vec2(.375, .125) / uTargetSize;
    vec2 e = vec2(-d.y, d.x);
    fragColor = .25 * (shadeSample(vUv + d, frames, f) + shadeSample(vUv - d, frames, f)
                    + shadeSample(vUv + e, frames, f) + shadeSample(vUv - e, frames, f));
}`;

function drawProviderGlyph(ctx, key, boxSize = 512) {
    const pathStr = GLYPH_PATHS[key] || GLYPH_PATHS.openai;
    const pad = boxSize * 0.08;
    const scale = (boxSize - pad * 2) / 24;
    ctx.save();
    ctx.translate(pad, pad);
    ctx.scale(scale, scale);
    const p2d = new Path2D(pathStr);
    ctx.fill(p2d, 'evenodd');
    ctx.restore();
}

function createMaskCanvas(key) {
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 512, 512);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ffffff';
    drawProviderGlyph(ctx, key, 512);
    return c;
}

function drawFallback2D(ctx, size, provider) {
    ctx.save();
    ctx.clearRect(0, 0, size, size);
    const half = size / 2;
    const outerR = size * 0.438;
    const innerR = size * 0.384;

    const rimGrad = ctx.createLinearGradient(0, size * 0.85, size, size * 0.15);
    rimGrad.addColorStop(0, '#ffffff');
    rimGrad.addColorStop(0.55, '#eef2f6');
    rimGrad.addColorStop(0.85, '#cfd6df');
    rimGrad.addColorStop(1, '#ffffff');
    ctx.beginPath();
    ctx.arc(half, half, outerR, 0, Math.PI * 2);
    ctx.fillStyle = rimGrad;
    ctx.fill();
    ctx.lineWidth = Math.max(1, size * 0.022);
    ctx.strokeStyle = 'rgba(130, 140, 155, 0.42)';
    ctx.stroke();

    const poolGrad = ctx.createRadialGradient(half * 0.78, half * 0.72, size * 0.04, half, half, innerR);
    poolGrad.addColorStop(0, '#444952');
    poolGrad.addColorStop(0.62, provider.fallback[0]);
    poolGrad.addColorStop(1, '#585e68');
    ctx.beginPath();
    ctx.arc(half, half, innerR, 0, Math.PI * 2);
    ctx.fillStyle = poolGrad;
    ctx.fill();

    const glyphBox = outerR * 2 * provider.glyphScale / 0.84;
    ctx.translate(half - glyphBox / 2, half - glyphBox / 2);
    const iconGrad = ctx.createLinearGradient(0, 0, glyphBox, glyphBox);
    iconGrad.addColorStop(0, provider.fallback[2]);
    iconGrad.addColorStop(0.48, '#ffffff');
    iconGrad.addColorStop(1, provider.fallback[1]);
    ctx.fillStyle = iconGrad;
    ctx.strokeStyle = iconGrad;
    drawProviderGlyph(ctx, provider.key, glyphBox);
    ctx.restore();
}

function targetPhysicalSize(cssSize) {
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    return Math.max(cssSize, Math.round(cssSize * dpr));
}

// --- SINGLE SHARED WEBGL2 ENGINE FOR ALL ORBS ACROSS CHAT, HEADER, MENU & QQ ---
let sharedEngine = null;

function getSharedEngine() {
    if (sharedEngine) return sharedEngine;
    const reducedQuery = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
    const glCanvas = document.createElement('canvas');
    glCanvas.width = glCanvas.height = 192;

    let gl = null;
    let prog = null;
    let pendingProg = null;
    let parallelPoll = 0;
    let locs = {};
    let maskTextures = [];
    let optics = null;
    let contextLost = false;

    async function loadOptics(program) {
        const image = new Image();
        image.src = new URL('./emblem-optics.webp', import.meta.url).href;
        await image.decode();
        if (contextLost || prog !== program) return;
        gl.activeTexture(gl.TEXTURE1);
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.uniform1i(locs.uOptics, 1);
        gl.activeTexture(gl.TEXTURE0);
        optics = tex;
        schedule();
    }
    const orbs = new Set();
    const metaListeners = new Set();

    function compile(type, src) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, src);
        gl.compileShader(shader);
        return shader;
    }

    function finishLink(candidate, vs, fs) {
        if (contextLost || !gl || pendingProg !== candidate) return false;
        pendingProg = null;
        if (!gl.getProgramParameter(candidate, gl.LINK_STATUS)) {
            for (const s of [vs, fs]) {
                if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
                    console.warn('[emblem]', gl.getShaderInfoLog(s));
                }
            }
            gl.deleteProgram(candidate);
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            gl = null;
            prog = null;
            return false;
        }
        prog = candidate;
        gl.useProgram(prog);
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        const aPos = gl.getAttribLocation(prog, 'aPos');
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

        locs = {};
        for (const name of [
            'uMask', 'uTime', 'uSpin', 'uTargetSize', 'uGlyphScale', 'uMode', 'uTilt', 'uImpulse',
            'uPoolTint', 'uRimTint', 'uOptics', 'uC1', 'uC2', 'uC3',
        ]) {
            locs[name] = gl.getUniformLocation(prog, name);
        }
        maskTextures = PROVIDER_LIST.map(p => {
            const tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, createMaskCanvas(p.key));
            gl.generateMipmap(gl.TEXTURE_2D);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            return tex;
        });
        loadOptics(prog).catch(error => console.warn('[emblem] Optical map unavailable', error));
        schedule();
        return true;
    }

    function initGL() {
        try {
            clearTimeout(parallelPoll);
            parallelPoll = 0;
            gl = glCanvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' });
            if (!gl) return false;
            const vs = compile(gl.VERTEX_SHADER, VS);
            const fs = compile(gl.FRAGMENT_SHADER, FS);
            if (!vs || !fs) { gl = null; return false; }
            const candidate = gl.createProgram();
            gl.attachShader(candidate, vs);
            gl.attachShader(candidate, fs);
            gl.linkProgram(candidate);
            pendingProg = candidate;
            const parallel = gl.getExtension('KHR_parallel_shader_compile');
            if (parallel && !gl.getProgramParameter(candidate, parallel.COMPLETION_STATUS_KHR)) {
                const poll = () => {
                    parallelPoll = 0;
                    if (contextLost || !gl || pendingProg !== candidate) return;
                    if (gl.getProgramParameter(candidate, parallel.COMPLETION_STATUS_KHR)) {
                        finishLink(candidate, vs, fs);
                    } else {
                        parallelPoll = setTimeout(poll, 20);
                    }
                };
                parallelPoll = setTimeout(poll, 16);
                return true;
            }
            return finishLink(candidate, vs, fs);
        } catch {
            gl = null;
            prog = null;
            pendingProg = null;
            return false;
        }
    }

    glCanvas.addEventListener('webglcontextlost', e => {
        e.preventDefault();
        clearTimeout(parallelPoll);
        parallelPoll = 0;
        contextLost = true;
        prog = null;
        pendingProg = null;
        optics = null;
        schedule();
    });
    glCanvas.addEventListener('webglcontextrestored', () => {
        contextLost = false;
        lastBoundProviderId = -1;
        lastClearedSize = -1;
        initGL();
        schedule();
    });

    function isStaticOnly() {
        return !optics || reducedQuery.matches || document.body.classList.contains('reduced-motion') || document.body.classList.contains('no-blur');
    }

    function ensureOrbCanvas(orb) {
        const cssSize = Number(orb.canvas.dataset.cssSize) || 24;
        const phys = targetPhysicalSize(cssSize);
        if (orb.canvas.width !== phys || orb.canvas.height !== phys) {
            orb.canvas.width = orb.canvas.height = phys;
        }
        if (glCanvas.width < phys || glCanvas.height < phys) {
            const next = Math.max(glCanvas.width, phys);
            glCanvas.width = glCanvas.height = next;
        }
        return phys;
    }

    let lastBoundProviderId = -1;
    let lastClearedSize = -1;

    function drawOrb(orb, timeSec, staticFrame) {
        const size = ensureOrbCanvas(orb);
        const key = typeof orb.getProvider === 'function' ? orb.getProvider() : (document.body.dataset.cwProvider || 'openai');
        const provider = PROVIDERS[key] || PROVIDERS.openai;
        if (!gl || !prog || !optics || contextLost) {
            if (orb.canvas.dataset.cwOptics !== 'fallback') orb.canvas.dataset.cwOptics = 'fallback';
            const reason = contextLost ? 'context-lost' : !gl ? 'no-webgl' : !prog ? 'shader-link' : 'optical-map';
            if (orb.canvas.dataset.cwOpticsFallback !== reason) orb.canvas.dataset.cwOpticsFallback = reason;
            drawFallback2D(orb.ctx, size, provider);
            return;
        }
        const mode = staticFrame ? 'metal-static' : 'metal-live';
        if (orb.canvas.dataset.cwOptics !== mode) orb.canvas.dataset.cwOptics = mode;
        if (orb.canvas.hasAttribute('data-cw-optics-fallback')) delete orb.canvas.dataset.cwOpticsFallback;
        const tilt = staticFrame ? { x: 0, y: 0, vx: 0, vy: 0, spin: 0 } : orb.tilt;
        if (lastClearedSize !== size) {
            gl.viewport(0, glCanvas.height - size, size, size);
            gl.clearColor(0, 0, 0, 0);
            lastClearedSize = size;
        }
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(0, glCanvas.height - size, size, size);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.disable(gl.SCISSOR_TEST);

        if (lastBoundProviderId !== provider.id) {
            lastBoundProviderId = provider.id;
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, maskTextures[provider.id]);
            gl.uniform1i(locs.uMask, 0);
            gl.uniform1f(locs.uGlyphScale, provider.glyphScale);
            gl.uniform1i(locs.uMode, provider.id);
            gl.uniform3fv(locs.uPoolTint, provider.poolTint);
            gl.uniform3fv(locs.uRimTint, provider.rimTint);
            gl.uniform3fv(locs.uC1, provider.c1);
            gl.uniform3fv(locs.uC2, provider.c2);
            gl.uniform3fv(locs.uC3, provider.c3);
        }
        gl.uniform1f(locs.uTime, timeSec + orb.phaseOffset + .26 * tilt.y);
        gl.uniform1f(locs.uSpin, tilt.spin || 0);
        gl.uniform1f(locs.uTargetSize, size);
        gl.uniform2f(locs.uTilt, tilt.x, tilt.y);
        gl.uniform2f(locs.uImpulse, Math.tanh(tilt.vx * .09), Math.tanh(tilt.vy * .09));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        orb.ctx.clearRect(0, 0, size, size);
        orb.ctx.imageSmoothingEnabled = false;
        orb.ctx.drawImage(glCanvas, 0, 0, size, size, 0, 0, size, size);
    }

    let raf = 0;
    let staticRaf = 0;
    let lastTs = 0;
    let nextPaint = 0;
    let time = 0, speed = 1;
    const pointer = { x: 0, y: 0, mx: 0, my: 0, movedAt: -Infinity };

    function onGlobalPointerMove(event) {
        const now = performance.now();
        if (now - pointer.movedAt < 100) {
            pointer.mx += event.clientX - pointer.x;
            pointer.my += event.clientY - pointer.y;
        } else {
            pointer.mx = pointer.my = 0;
        }
        pointer.x = event.clientX;
        pointer.y = event.clientY;
        pointer.movedAt = now;
    }

    function onGlobalPointerLeave() {
        pointer.movedAt = -Infinity;
        pointer.mx = pointer.my = 0;
    }

    function measureDirtyRects(list) {
        const vw = window.innerWidth || 0;
        const vh = window.innerHeight || 0;
        for (const orb of list) {
            if (!orb.rectDirty && orb.rect !== undefined) continue;
            orb.rectDirty = false;
            const r = orb.canvas.getBoundingClientRect();
            if (!r.width || !r.height) {
                orb.rect = null;
                orb.inViewport = false;
            } else {
                orb.rect = { cx: r.left + r.width / 2, cy: r.top + r.height / 2, width: r.width };
                orb.inViewport = r.bottom >= -48 && r.top <= vh + 48 && r.right >= -48 && r.left <= vw + 48;
            }
        }
    }

    function samplePointer(active, now, dt) {
        const age = now - pointer.movedAt;
        const limit = Math.min(1, 75 / Math.max(1, Math.hypot(pointer.mx, pointer.my)));
        pointer.mx *= limit;
        pointer.my *= limit;
        let moving = false;
        for (const orb of active) {
            if (advanceReflection(orb.tilt, orb.rect, pointer, age, dt)) moving = true;
        }
        pointer.mx = pointer.my = 0;
        return moving;
    }
    const invalidateRects = () => { for (const orb of orbs) orb.rectDirty = true; };
    const onGlobalPointerOut = e => { if (!e.relatedTarget) onGlobalPointerLeave(); };
    const onLayoutScroll = () => {
        invalidateRects();
        if (!raf && !staticRaf && !document.hidden && orbs.size) schedule();
    };
    window.addEventListener('pointermove', onGlobalPointerMove, { passive: true });
    window.addEventListener('pointerout', onGlobalPointerOut, { passive: true });
    window.addEventListener('blur', onGlobalPointerLeave, { passive: true });
    window.addEventListener('scroll', onLayoutScroll, { passive: true, capture: true });

    function visibleOrbs() {
        if (document.hidden) return [];
        const sheldHidden = document.body.matches('.cw-native-page-open, .cw-workbench-open, .cw-qq-open');
        const list = [];
        for (const orb of orbs) {
            if (!orb.canvas?.isConnected) {
                orbs.delete(orb);
                continue;
            }
            if (sheldHidden && orb.canvas.closest('#sheld')) continue;
            if (!orb.isVisible || orb.isVisible()) list.push(orb);
        }
        return list;
    }

    function stopLoop() {
        onGlobalPointerLeave();
        for (const orb of orbs) orb.tilt = createReflection();
        if (raf) {
            cancelAnimationFrame(raf);
            raf = 0;
        }
        if (staticRaf) {
            cancelAnimationFrame(staticRaf);
            staticRaf = 0;
        }
    }

    function tick(now) {
        raf = 0;
        const active = visibleOrbs();
        if (!active.length) return;
        // Batch all geometry reads before any WebGL or 2D canvas writes.
        measureDirtyRects(active);
        const paintList = active.filter(orb => orb.inViewport);
        if (!paintList.length) return;
        if (isStaticOnly()) {
            for (const orb of paintList) drawOrb(orb, 0, true);
            return;
        }
        // Native high-refresh pacing (up to 320Hz) while interacting or generating; smooth 120Hz when motionless idle.
        const busy = paintList.some(orb => orb.isBusy?.());
        const interacting = busy || (now - pointer.movedAt) < 1200;
        if (!interacting && nextPaint && now < nextPaint) {
            raf = requestAnimationFrame(tick);
            return;
        }
        const elapsed = Math.min(.05, Math.max(0, (now - lastTs) / 1000));
        const dt = Math.min(.04, elapsed);
        lastTs = now;
        nextPaint = interacting ? 0 : now + 8.1;
        speed += ((busy ? 2.15 : 1) - speed) * (1 - Math.exp(-dt * 6));
        time = (time + elapsed * speed) % 24;
        samplePointer(paintList, now, elapsed);
        for (const orb of paintList) drawOrb(orb, time, false);
        raf = requestAnimationFrame(tick);
    }

    function schedule() {
        invalidateRects();
        for (const fn of metaListeners) fn();
        const active = visibleOrbs();
        if (!active.length) {
            stopLoop();
            return;
        }
        if (isStaticOnly()) {
            stopLoop();
            if (!staticRaf) {
                staticRaf = requestAnimationFrame(() => {
                    staticRaf = 0;
                    const list = visibleOrbs();
                    if (!list.length) return;
                    measureDirtyRects(list);
                    for (const orb of list) if (orb.inViewport) drawOrb(orb, 0, true);
                });
            }
            return;
        }
        if (!raf) {
            lastTs = performance.now();
            nextPaint = lastTs;
            raf = requestAnimationFrame(tick);
        }
    }

    let lastBodySig = '';
    const readBodySig = () => {
        const b = document.body;
        return `${b.dataset.cwProvider || ''}|${b.classList.contains('cw-native-page-open') ? 1 : 0}${b.classList.contains('cw-workbench-open') ? 1 : 0}${b.classList.contains('cw-qq-open') ? 1 : 0}${b.classList.contains('reduced-motion') ? 1 : 0}${b.classList.contains('no-blur') ? 1 : 0}`;
    };
    lastBodySig = readBodySig();
    const bodyObserver = new MutationObserver(() => {
        const nextSig = readBodySig();
        if (nextSig === lastBodySig) return;
        lastBodySig = nextSig;
        schedule();
    });
    bodyObserver.observe(document.body, { attributes: true, attributeFilter: ['data-cw-provider', 'class'] });
    reducedQuery.addEventListener('change', schedule);
    window.addEventListener('resize', schedule, { passive: true });
    document.addEventListener('visibilitychange', schedule);
    document.addEventListener('cw:panel-open', schedule);
    document.addEventListener('cw:nav-layout-changed', onLayoutScroll);
    document.addEventListener('cw:connection-changed', schedule);
    document.addEventListener('cw:agy-state', schedule);
    window.addEventListener('pagehide', () => {
        clearTimeout(parallelPoll);
        parallelPoll = 0;
        stopLoop();
        bodyObserver.disconnect();
        reducedQuery.removeEventListener('change', schedule);
        window.removeEventListener('resize', schedule);
        window.removeEventListener('pointermove', onGlobalPointerMove);
        window.removeEventListener('pointerout', onGlobalPointerOut);
        window.removeEventListener('blur', onGlobalPointerLeave);
        window.removeEventListener('scroll', onLayoutScroll, true);
        document.removeEventListener('visibilitychange', schedule);
        document.removeEventListener('cw:panel-open', schedule);
        document.removeEventListener('cw:nav-layout-changed', onLayoutScroll);
        document.removeEventListener('cw:connection-changed', schedule);
        document.removeEventListener('cw:agy-state', schedule);
    }, { once: true });

    // Some software/inbox GL drivers complete the shader synchronously. Linking
    // calls schedule(), so initialize only after the animation state, pointer
    // state and observers above exist. Otherwise the caught TDZ error silently
    // discards the valid program after it has already requested the optics map.
    initGL();
    sharedEngine = {
        register({ canvas, host, getProvider, isVisible, isBusy, phaseOffset = 0 }) {
            const ctx = canvas?.getContext('2d');
            if (!canvas || !ctx) return { refresh() {}, dispose() {} };
            const tilt = createReflection();
            const orb = { canvas, ctx, host, tilt, rect: undefined, rectDirty: true, inViewport: false, getProvider, isVisible, isBusy, phaseOffset };
            orbs.add(orb);
            schedule();
            return {
                refresh: schedule,
                paintAt(tSec) { drawOrb(orb, tSec, false); },
                dispose() {
                    orbs.delete(orb);
                    if (!visibleOrbs().length) stopLoop();
                },
            };
        },
        addMetaListener(fn) {
            metaListeners.add(fn);
            return () => metaListeners.delete(fn);
        },
        schedule,
    };
    return sharedEngine;
}

export function createEmblemElement(variant = 'pill') {
    const wrap = document.createElement('span');
    wrap.className = `cw-provider-emblem cw-provider-emblem--${variant}`;
    wrap.setAttribute('aria-hidden', 'true');
    const canvas = document.createElement('canvas');
    const cssSize = variant === 'hero' ? 48 : variant === 'message' ? 28 : 30;
    canvas.dataset.cssSize = String(cssSize);
    canvas.width = canvas.height = targetPhysicalSize(cssSize);
    wrap.append(canvas);
    return { wrap, canvas };
}

export function getProviderMeta(key) {
    const provider = PROVIDERS[key] || PROVIDERS.openai;
    const lockup = BRAND_LOCKUPS[provider.key] || BRAND_LOCKUPS.openai;
    return { ...provider, ...lockup };
}

// Mount a lightweight live liquid-metal orb sharing the single WebGL2 context (e.g. latest chat / QQ reply)
export function registerProviderOrb({ canvas, host, getProvider, isVisible, isBusy, phaseOffset = 0 }) {
    return getSharedEngine().register({ canvas, host, getProvider, isVisible, isBusy, phaseOffset });
}

export function setupProviderEmblems({
    pillCanvas,
    pillHost,
    heroCanvas,
    heroHost,
    heroTitle,
    heroBrand,
    isBusy = () => false,
    eventSource,
    eventTypes,
}) {
    const engine = getSharedEngine();
    let lastBrandKey = '';

    function activeProviderKey() {
        return document.body.dataset.cwProvider || 'openai';
    }

    function syncHeroMeta() {
        const key = activeProviderKey();
        const p = PROVIDERS[key] || PROVIDERS.openai;
        const lockup = BRAND_LOCKUPS[p.key] || BRAND_LOCKUPS.openai;
        if (heroTitle && heroTitle.textContent !== p.name) heroTitle.textContent = p.name;
        if (heroBrand && lastBrandKey !== p.key) {
            lastBrandKey = p.key;
            heroBrand.dataset.company = p.key;
            heroBrand.setAttribute('aria-label', lockup.company);
            heroBrand.innerHTML = `${lockup.markSvg}${lockup.wordmarkSvg}`;
        }
    }

    function isChatStageVisible() {
        if (document.body.matches('.cw-native-page-open, .cw-workbench-open, .cw-qq-open')) return false;
        return Boolean(pillHost?.isConnected);
    }

    function isHeroOpen() {
        return Boolean(heroHost?.isConnected && heroHost.matches(':popover-open'));
    }

    const unsubMeta = engine.addMetaListener(syncHeroMeta);
    const pillOrb = pillCanvas ? engine.register({
        canvas: pillCanvas,
        host: pillHost,
        getProvider: activeProviderKey,
        isVisible: isChatStageVisible,
        isBusy,
        phaseOffset: 0,
    }) : null;
    const heroOrb = heroCanvas ? engine.register({
        canvas: heroCanvas,
        host: heroHost,
        getProvider: activeProviderKey,
        isVisible: isHeroOpen,
        isBusy,
        phaseOffset: 0,
    }) : null;

    heroHost?.addEventListener('toggle', engine.schedule);
    if (eventSource && eventTypes) {
        for (const name of ['GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED']) {
            if (eventTypes[name]) eventSource.on(eventTypes[name], engine.schedule);
        }
    }

    syncHeroMeta();
    engine.schedule();

    return {
        refresh: engine.schedule,
        dispose() {
            unsubMeta();
            pillOrb?.dispose();
            heroOrb?.dispose();
        },
    };
}
