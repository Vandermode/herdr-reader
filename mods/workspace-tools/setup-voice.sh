#!/bin/bash
# Optional local transcription. No sudo, recorder invocation or live audio.
set -euo pipefail
umask 077
D="$HOME/.local/share/herdr-reader/voice"
mkdir -p "$D"
cd "$D"
if [[ "$(uname)" == Darwin ]]; then
  export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
  command -v whisper-cli >/dev/null || brew install whisper-cpp
  command -v ffmpeg >/dev/null || brew install ffmpeg
else
  # WSL Ubuntu 24.04. Extract signed-index packages into this user directory.
  if [[ ! -x pulse/usr/bin/parec ]]; then
    mkdir -p packages pulse
    (cd packages
      apt-get download pulseaudio-utils libpulse0 libsndfile1 libx11-xcb1 libasyncns0 libogg0 libflac12t64 libvorbis0a libvorbisenc2 libopus0 libmpg123-0t64 libmp3lame0
      for pkg in ./*.deb; do dpkg-deb -x "$pkg" ../pulse; done)
  fi
  if [[ ! -x build/bin/whisper-cli ]]; then
    if ! command -v cmake >/dev/null; then
      uv venv --allow-existing cmake-env
      uv pip install --python cmake-env/bin/python cmake==3.31.6
      export PATH="$PWD/cmake-env/bin:$PATH"
    fi
    commit=4979e04f5dcaccb36057e059bbaed8a2f5288315
    [[ -d src ]] || git clone --branch v1.8.2 --depth 1 https://github.com/ggml-org/whisper.cpp.git src
    [[ "$(git -C src rev-parse HEAD)" == "$commit" ]]
    cmake -S src -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF
    cmake --build build --target whisper-cli -j 3
  fi
fi
model=ggml-large-v3-turbo-q5_0.bin
checksum=394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2
if ! echo "$checksum  $model" | shasum -a 256 -c - 2>/dev/null; then
  curl -fsSL --retry 3 "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$model" -o "$model.part"
  echo "$checksum  $model.part" | shasum -a 256 -c -
  mv "$model.part" "$model"
fi
touch words.txt
