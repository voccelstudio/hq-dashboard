/* ===== PRODUCT DESIGN / INDUSTRIAL DESIGN =====
   Sección dedicada a diseño industrial y de producto.

   Fuentes: todas verificadas en dos capas antes de entrar acá —
     directo  (HTTP 200 + <item> o <entry> + fecha parseable) y
     rss2json  (status:"ok" con 10 items, 6/6 respondieron bien).
*/
(function () {
  // Reusa el motor de feeds que ya está en news.js (mismo cache, timeout,
  // dedupe, fallback honesto). Montarlo con mountNewsFeed evita duplicar esa
  // lógica, que es la parte que importa.
  if (typeof window.mountNewsFeed !== 'function') return;

  var DESIGN_SOURCES = {
    DESIGN: [
      { name: 'Core77', url: 'https://www.core77.com/blog/rss.xml' },
      { name: 'Yanko Design', url: 'https://www.yankodesign.com/feed/' },
      { name: 'Designboom Design', url: 'https://www.designboom.com/design/feed/' },
      { name: 'Design Milk', url: 'https://design-milk.com/feed/' },
      { name: 'Creative Review', url: 'https://www.creativereview.co.uk/feed/' },
      { name: 'Designboom Tech', url: 'https://www.designboom.com/technology/feed/' }
    ],
    // Subconjunto enfocado en objeto y gadget, sin revista de diseño gráfico.
    DESIGN_BETA: [
      { name: 'Core77', url: 'https://www.core77.com/blog/rss.xml' },
      { name: 'Yanko Design', url: 'https://www.yankodesign.com/feed/' },
      { name: 'Designboom Tech', url: 'https://www.designboom.com/technology/feed/' },
      { name: 'Design Milk', url: 'https://design-milk.com/feed/' }
    ]
  };

  var READING_LIST = [
    { name: 'Core77', url: 'https://www.core77.com/', cat: 'INDUSTRIAL DESIGN',
      icon: 'precision_manufacturing', tag: 'DAILY', desc: 'El estándar de facto: producto, materiales y prototipos.' },
    { name: 'Yanko Design', url: 'https://www.yankodesign.com/', cat: 'INDUSTRIAL DESIGN',
      icon: 'category', tag: 'DAILY', desc: 'Objetos y gadgets con mucho criterio visual.' },
    { name: 'Designboom', url: 'https://www.designboom.com/', cat: 'DESIGN / TECH',
      icon: 'auto_awesome', tag: 'DAILY', desc: 'Diseño, gadgets y arquitectura. Muy denso en imágenes.' },
    { name: 'Design Milk', url: 'https://design-milk.com/', cat: 'INTERIORES / OBJETOS',
      icon: 'chair', tag: 'DAILY', desc: 'Mobiliario e interiores de autor.' },
    { name: 'Creative Review', url: 'https://www.creativereview.co.uk/', cat: 'GRAPHIC / AD',
      icon: 'palette', tag: 'WEEKLY', desc: 'Diseño gráfico, tipografía y publicidad.' },
    { name: 'Dezeen', url: 'https://www.dezeen.com/', cat: 'ARQUITECTURA',
      icon: 'architecture', tag: 'DAILY', desc: 'Arquitectura y diseño de producto.' },
    { name: 'Core77 Blog', url: 'https://www.core77.com/blog', cat: 'FUNDAMENTALS',
      icon: 'school', tag: 'ARCHIVO', desc: 'Tutoriales de manufacturing y materiales.' },
    { name: 'iFixit', url: 'https://www.ifixit.com/', cat: 'REPARACIÓN',
      icon: 'build', tag: 'HUB', desc: 'Teardown y reparabilidad: diseño visto por dentro.' }
  ];

  function renderReadingList() {
    var grid = document.getElementById('designLinks');
    if (!grid) return;
    grid.innerHTML = READING_LIST.map(function (l) {
      return '<a class="link-card" href="' + l.url + '" target="_blank" rel="noopener noreferrer">' +
        '<span class="status-tag">' + l.tag + '</span>' +
        '<span class="material-symbols-outlined icon">' + l.icon + '</span>' +
        '<span class="name">' + l.name + '</span>' +
        '<span class="category">' + l.cat + '</span>' +
        '<span class="url">' + l.url.replace(/^https?:\/\//, '') + '</span>' +
        '<span class="desc">' + l.desc + '</span>' +
        '</a>';
    }).join('');
  }

  function boot() {
    renderReadingList();
    var count = document.getElementById('designSourceCount');
    if (count) count.textContent = String(DESIGN_SOURCES.DESIGN.length);

    /* Montaje perezoso: esta vista está oculta al arrancar, así que pegarle a
       6 feeds en el boot es ancho de banda desperdiciado (y suma presión al
       rate limit de rss2json). Se monta la primera vez que se abre, y desde
       ahí queda cacheado como cualquier otro panel. */
    var mounted = false;
    var mount = function () {
      if (mounted) return;
      mounted = true;
      window.designMount = window.mountNewsFeed({
        catsId: 'designCategories',
        listId: 'designList',
        healthId: 'designHealth',
        refreshId: 'refreshDesignBtn',
        sources: DESIGN_SOURCES,
        defaultCat: 'DESIGN',
        // Namespace propio: la cache de la sección design no pisa la del terminal.
        ns: 'design_'
      });
    };

    // Si el usuario entró por #design, hay que montar ya.
    if (location.hash === '#design') mount();

    // El bundle dispara este evento en cada cambio de vista.
    document.addEventListener('view:changed', function (e) {
      if (e.detail && e.detail.view === 'design') mount();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();