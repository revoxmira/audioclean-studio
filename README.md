# AudioClean Studio

Estudio virtual de limpieza, restauración y procesamiento inteligente de audio y voz. Aplicación web profesional, sin suscripciones, sin servidores externos y sin cuentas.

**🔒 PROCESAMIENTO LOCAL: TUS GRABACIONES NO SALEN DE ESTE DISPOSITIVO.**

## Qué hace de verdad

- **Importación**: arrastrar y soltar o selector de archivos. WAV, MP3, M4A y FLAC mediante `decodeAudioData` del navegador. Muestra nombre, duración, frecuencia de muestreo, canales, tamaño, pico, RMS y LUFS aproximado.
- **Cadena DSP real con Web Audio API**: filtro pasa-altos, pasa-bajos, ecualizador paramétrico de 3 bandas, de-esser, compresor (umbral, ratio, ataque, liberación, knee, makeup, medidor de reducción de ganancia), limitador y puerta de ruido real (AudioWorklet en tiempo real y envolvente en el render offline). Todo audible en tiempo real y aplicado también en el render offline.
- **Reducción de ruido espectral real**: STFT con FFT radix-2 escrita en el proyecto, perfil de ruido estimado de los primeros 0,5 s, sustracción espectral con puerta y reconstrucción por overlap-add. Se procesa por bloques, con progreso y cancelación.
- **RNNoise neuronal real**: la red neuronal de Xiph.Org (modelo 0.2) compilada a WebAssembly (build de Jitsi, `@jitsi/rnnoise-wasm` 0.2.1) e incluida en el repositorio (`js/rnnoise/rnnoise-sync.js`, con el wasm incrustado), así que funciona sin conexión. Mezcla a mono, remuestrea a 48 kHz, procesa en tramas de 480 muestras (10 ms) y devuelve el audio a su frecuencia original. Con control de mezcla, progreso y cancelación. Límites: mono, 48 kHz, entrenada para voz (no para música), latencia de unos 10–20 ms y remuestreo por interpolación lineal.
- **RNNoise neuronal en directo con el micrófono**: interruptor «RNNoise en directo» (activo por defecto) que aplica la reducción de ruido neuronal a la señal del micro en tiempo real; con el interruptor apagado, la señal pasa sin procesar. Escucha de control (monitor) apagada por defecto —solo con auriculares, para evitar acoples—, medidores de nivel de entrada y de salida, indicador de voz detectada (VAD de RNNoise) y grabación de la señal PROCESADA: al detener, el botón «Usar esta toma» carga la toma en el editor como un audio más (EQ, normalización, exportación). El módulo WASM se carga de forma diferida al activar la función, no al cargar la página. Límites honestos: latencia total de unos 100 ms, usa `ScriptProcessorNode` (deprecado, pero el camino que hoy funciona en Safari en iPhone; cargar el WASM dentro de un AudioWorklet es poco fiable en Safari), solo voz mono a 48 kHz, y funciona sin conexión una vez cargada la página.
- **Dereverberación experimental**: puerta espectral que atenúa las colas de reverberación. Método modesto y limitado.
- **Auto Voice Restore**: analiza ruido de fondo, exceso de graves, sibilancias, clipping y rango dinámico, presenta un informe y propone ajustes que el usuario puede aceptar o modificar.
- **Análisis de sonoridad**: LUFS integrado, momentáneo y a corto plazo (aproximados, con ponderación K aproximada), True Peak estimado, RMS, pico y detección de clipping. Perfiles orientativos: podcast, locución, vídeo, radio y archivos de voz.
- **Grabación directa**: selección de micrófono, monitorización, grabación, pausa, reanudación y detención con MediaRecorder.
- **Comparación A/B**: original y procesado con la misma posición temporal, ambas formas de onda visibles.
- **Exportación**: WAV PCM 16 bits, 24 bits y 32 bits float (codificador propio), con selección de frecuencia de muestreo y canales. MP3 mediante lamejs (CDN opcional).
- **Presets**: Locución profesional, Podcast, Entrevista, Voz en exteriores, Grabaciones domésticas y Voz telefónica. Guardar, duplicar, renombrar y eliminar presets personalizados (localStorage).
- **Privacidad**: sin subida a servidores, sin APIs de pago, sin publicidad, sin cuentas y sin telemetría. La única carga externa opcional es lamejs desde un CDN para exportar a MP3.

## Qué NO hace (honestamente)

- **La reducción de ruido neuronal en directo no sirve para tocar en directo ni para música**. Usa `ScriptProcessorNode` (deprecado pero necesario en Safari) con unos 100 ms de latencia, trabaja solo con voz mono a 48 kHz y la monitorización exige auriculares para no acoplarse.
- **No hay dereverberación neuronal**. El módulo actual es una puerta espectral experimental.
- **No hay FFmpeg WebAssembly**. La importación usa `decodeAudioData` del navegador; los formatos dependen de lo que soporte cada navegador.
- **El MP3 necesita conexión** para cargar lamejs desde el CDN. Sin conexión, la exportación a MP3 muestra un error claro. El WAV funciona siempre, sin conexión.
- **Los LUFS son aproximados**. La ponderación K es una aproximación y no sustituye a un medidor BS.1770 certificado.
- **El de-esser** aplica un corte continuo proporcional a la intensidad; el umbral se guarda con el preset pero el corte no es dependiente del nivel en tiempo real en esta versión.
- La normalización por sonoridad usa el RMS como proxy aproximado de la sonoridad.

## Cómo ejecutarlo

No hay paso de compilación. Es un sitio estático.

Opción 1, abrir directamente:

```bash
# Abre index.html en el navegador (Chrome, Edge, Firefox o Safari).
```

Opción 2, servidor local (recomendado, necesario para el AudioWorklet y los módulos ES):

```bash
cd audioclean-studio
python3 -m http.server 8000
# Abre http://localhost:8000 en el navegador.
```

O con Node:

```bash
npx serve .
```

Nota: el micrófono y el AudioWorklet requieren un contexto seguro (localhost o HTTPS). En GitHub Pages funciona por HTTPS.

## Publicación en GitHub Pages

1. Sube el contenido de este directorio a un repositorio de GitHub (rama `main`, raíz).
2. En el repositorio: **Settings → Pages → Build and deployment → Deploy from a branch → rama `main` → carpeta `/ (root)` → Save**.
3. La web queda publicada en `https://<usuario>.github.io/<repositorio>/`.

## Arquitectura

```
index.html          Interfaz (en castellano), todas las secciones
styles.css          Diseño DAW: negro y gris carbón, azul eléctrico y turquesa
js/
  app.js            Lógica principal: importación, reproducción, A/B,
                    grabación, presets, exportación, Auto Voice Restore
  dsp.js            Cadena DSP (Web Audio API), puerta offline, normalización,
                    render offline con OfflineAudioContext
  gate-processor.js AudioWorklet de la puerta de ruido en tiempo real
  noise.js          FFT radix-2, STFT, reducción de ruido espectral,
                    dereverberación experimental
  rnnoise.js        RNNoise neuronal (WebAssembly): carga del módulo,
                    remuestreo a 48 kHz mono, tramas de 480 muestras,
                    mezcla seco/procesado, progreso y cancelación
  live-mic.js       Micrófono en directo con RNNoise: ScriptProcessorNode
                    (no AudioWorklet, por Safari), FIFO de tramas de
                    480 muestras a 48 kHz, monitor, medidores, VAD y
                    grabación de la señal procesada
  rnnoise/          Build de RNNoise incluido en el repo
                    (rnnoise-sync.js, wasm incrustado) + licencias
                    (NOTICES.md, LICENSE-Jitsi-Apache-2.0.txt)
  analysis.js       Pico, RMS, LUFS aproximado, True Peak, clipping,
                    análisis de la grabación, perfiles de sonoridad
  export.js         Codificador WAV (16/24/32 bits), MP3 con lamejs
  presets.js        Presets integrados y personalizados (localStorage)
```

## Compatibilidad

Optimizado para Chrome, Edge, Firefox y Safari; iPhone, iPad y Android. La interfaz es responsive y los controles deslizantes son táctiles. Algunas funciones dependen del navegador: la puerta de ruido en tiempo real necesita AudioWorklet; si no está disponible, se aplica solo en el render offline y se avisa en la interfaz.

## Licencias de terceros

- **RNNoise** (Xiph.Org Foundation, Jean-Marc Valin, Mozilla): red neuronal de supresión de ruido, licencia BSD de 3 cláusulas. El texto completo está en `js/rnnoise/NOTICES.md`.
- **@jitsi/rnnoise-wasm 0.2.1** (Jitsi): compilación WebAssembly de RNNoise (modelo 0.2, archivo único con el wasm incrustado), licencia Apache 2.0. El texto completo está en `js/rnnoise/LICENSE-Jitsi-Apache-2.0.txt`. El build compila el código exacto de https://github.com/xiph/rnnoise (ver su `build.sh`: el submódulo `rnnoise` apunta a ese repositorio). El wasm incrustado se comprobó al integrarlo: 1 440 118 bytes, magia `\0asm`, versión 1. No se carga nada de RNNoise desde un CDN en tiempo de ejecución.
- **lamejs** (solo se carga si se exporta a MP3): librería de codificación MP3 basada en LAME, licencia LGPL. Se carga desde el CDN de jsDelivr (`https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js`). No se incluye en el repositorio.
- El resto del código (FFT, STFT, DSP, codificador WAV, análisis) es original de este proyecto.

## Fases

- Fase 1 (esta versión): interfaz, importación, reproducción, formas de onda, analizador y medidores.
- Fase 2 (esta versión): ecualizador, compresor, limitador, puerta, de-esser, normalización y DSP real.
- Fase 3 (esta versión): integración real de RNNoise por WebAssembly (offline, mono a 48 kHz, modelo 0.2 incluido en el repo).
- Fase 3b (esta versión): RNNoise neuronal en directo con el micrófono (ScriptProcessorNode, medidores de entrada/salida, VAD, monitor con auriculares y grabación de la señal procesada).
- Fase 4 (pendiente): dereverberación real (modelo neuronal o algoritmo avanzado).
- Fase 5 (esta versión, básica): Auto Voice Restore con informe y ajustes sugeridos.
- Fase 6 (esta versión): grabación, comparación A/B y exportación.
- Fase 7 (esta versión): diseño responsive y funcionamiento offline salvo el MP3.
- Fase 8 (pendiente): pruebas completas en dispositivos reales.
