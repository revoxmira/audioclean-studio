# Avisos de terceros — RNNoise

## RNNoise (el modelo y la librería de supresión de ruido)

Código original de https://github.com/xiph/rnnoise (Xiph.Org Foundation).
Licencia BSD de 3 cláusulas. Texto completo (archivo `COPYING` del
repositorio original, consultado el 8 de diciembre de 2026):

```
Copyright (c) 2017, Mozilla
Copyright (c) 2007-2017, Jean-Marc Valin
Copyright (c) 2005-2017, Xiph.Org Foundation
Copyright (c) 2003-2004, Mark Borgerding

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:

- Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.

- Redistributions in binary form must reproduce the above copyright
notice, this list of conditions and the following disclaimer in the
documentation and/or other materials provided with the distribution.

- Neither the name of the Xiph.Org Foundation nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE FOUNDATION
OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Envoltorio WebAssembly de Jitsi

El archivo `rnnoise-sync.js` es la compilación WebAssembly de RNNoise
del proyecto `@jitsi/rnnoise-wasm` 0.2.1
(https://github.com/jitsi/rnnoise-wasm), que compila el código exacto
de https://github.com/xiph/rnnoise con Emscripten (ver su `build.sh`:
el submódulo `rnnoise` apunta a `https://github.com/xiph/rnnoise.git`).

Ese envoltorio se distribuye bajo la licencia Apache 2.0; el texto
completo está en `LICENSE-Jitsi-Apache-2.0.txt` en esta misma carpeta.

El archivo `rnnoise-sync.js` es la compilación de un solo archivo
(SINGLE_FILE) del modelo RNNoise 0.2, con el binario wasm incrustado
en base64 (1 440 118 bytes, magia `\0asm`, versión 1, comprobado al
integrarlo). No se carga nada de RNNoise desde un CDN en tiempo de
ejecución: todo está incluido en este repositorio y funciona sin
conexión una vez cargada la página.
