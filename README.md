A fork of TurboWarp's `scratch-gui` with a built-in touch adaptation addon, packaged for Android.A hosted build is available at https://arepo5671.github.io/turbowarp-touch/.

## Differences from upstream

One addon is added: **Touch Pinch Zoom** (`touch-pinch-zoom`). It is registered in the editor's own addon system (`addons.html`), is enabled by default, and has no settings entries.

- Two-finger pinch is converted into a `ctrlKey` wheel event on the Blockly workspace, so spreading zooms in and pinching zooms out.
- On the costume canvas, a single-finger `touchstart` is held until one of three things happens:
  - a second finger arrives -> zoom mode (the held start is discarded, nothing is drawn);
  - the finger moves past 12px -> drawing mode (the start and buffered moves are replayed);
  - the finger lifts -> one dot is committed at lift time.
- A draining state blocks remaining single-finger touch events from the second finger down until every finger is up, so staggered lifts leave no stray stroke.

Long-press right-click is provided by the Android WebView itself.

## License

TurboWarp's modifications to Scratch are licensed under the GNU General Public License v3.0. See LICENSE or https://www.gnu.org/licenses/ for details.

The following is the original license for scratch-gui, which we are required to retain. This is NOT the license of this project.

```
Copyright (c) 2016, Massachusetts Institute of Technology
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

src/lib/default-project/dango.svg is based on [Twemoji](https://twemoji.twitter.com/) and is licensed under CC BY 4.0 https://creativecommons.org/licenses/by/4.0/
