#!/bin/zsh
# Klik 2x file ini untuk menyalakan Dashboard Live Chat MIJ
cd "$(dirname "$0")"
[ -d node_modules ] || npm install
(sleep 2 && open "http://localhost:3939") &
npm start
