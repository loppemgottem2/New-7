# House of Intruders

A 3D mobile game (landscape, touch controls). You come home to your house in a quiet suburban
neighborhood and find that intruders have moved in. Kill them or get them out, room by room,
alone or with friends on a shared server.

## Run it

```bash
npm install
npm start          # http://localhost:3000
```

Open the address on your phone (same Wi-Fi: `http://<your-computer-ip>:3000`) and turn the phone
sideways. Multiplayer needs this Node server, which serves the game and relays multiplayer
traffic. For play over the internet, deploy it to any Node host that supports WebSockets
(Render, Railway, Fly.io, a VPS...). It listens on `PORT` (default 3000).

## How to play

| Control | What it does |
| --- | --- |
| Left joystick | Move: push a little to walk, all the way to run |
| Drag on the right side | Look around |
| Pinch | Zoom the camera. Zoom all the way in for first person: you only see your hands and legs, and other players still see your whole body |
| Sword button | Attack with the item in your hand: swing, throw a grenade, drink or heal, toggle the flashlight |
| Arrow button | Jump |
| Crouch button | Crouch (toggle): crouch-walk and squeeze under low gaps |
| Throw button | Throw what's in your hand. Grenades: press the sword button to pull the pin, then THROW before it goes off in your hand |
| Doors | Tap anywhere on a door to open or close it |
| Pop-up prompts | Tap "Pick up", "Open", "Turn On", "Give Teddy Bear"... on the prompt floating over the object |
| Hotbar, backpack | Tap a slot to hold that item. The backpack opens the inventory: tap an item, then a slot, to move it. Drop or use items from there |
| Leave | Back to the main menu (asks you to confirm) |

Desktop testing: WASD to move, drag the mouse to look, wheel to zoom, F to attack, E to interact,
Space to jump, 1-5 for hotbar slots, B for the backpack.

### Combat

Every limb has its own hitbox, and so does every weapon: your swing has to actually connect. Head hits
do more damage. Every hit staggers an intruder for a moment, and heavy weapons (shovel, bat, golf club,
frying pan) can knock them over; they get back up after a few seconds. Dead bodies ragdoll, yours too.

### Rounds and houses

Every round you come home to one of these premade houses, picked at random:

- **Small house**: dirty, cramped hallway, 7 small rooms
- **Medium house**: the original layout (living room, kitchen, hallway, two bedrooms, bathroom, storage room)
- **Luxury mansion**: three stories joined by a spiral staircase, with candles, chandeliers, red carpets
  and antiques (parlor with fireplace, dining hall, library, master suite, ballroom with piano, study, attic)
- **Duplex apartment**: a two-story building where your apartment is either upstairs (outside stairs)
  or downstairs; the other apartment is empty and locked

Each round mixes the intruder types (no more 4 Grandpas in a row). The intruders spawn once per round, in random rooms, each with a random difficulty (most are average or
worse, a few are tough). Clear them all and you move to a new house. Get knocked out with other players
still alive and you spectate with a flying camera until the next house. If you're the only player
left, it's game over and you restart. Every player sends a heartbeat, and the player list in the top
right shows who is alive, spectating, down, or has lost connection. Doors, kitchen cabinets, the bathroom vanity and the fridge all open
and close. Every room has a light switch. With the lights off the house is dark, apart from the
evening sun coming through the windows.

### Intruders (100 health each)

- **Grandpa**: wanders until he spots you, then runs to the nearest chair, stool, lamp, box or
  table, lifts it over his head and throws it at you. Heavier and faster furniture does more
  damage. He never hits you himself: he keeps his distance and only throws furniture. His aim and
  throw strength vary, and he sometimes hesitates before grabbing the next piece.
- **Grandma**: stands still and won't leave. Hold a weapon near her and she runs away from you.
  Scare her enough and she runs out the front door. Or find the **Teddy Bear** somewhere in the
  house and give it to her, and she happily walks out.
- **Squatter**: random scruffy looks (dirty clothes, often crazy hair). Hangs around the kitchen, picks
  up items like you do (one at a time), drops them, and uses them on you: weapons, grenades, or healing
  itself. When it spots you it randomly fights or runs, and now and then throws furniture. It drops
  whatever it's holding when it goes down.
- **The Hider**: an old to middle-aged man in a brown sweater and jeans, carrying a hatchet. He
  works out the darkest spot in the house (lights off, far from windows) and hides there. Step into his room, even in the dark,
  and he chases you down. Throw a **grenade** into his room from the doorway first.

New, bigger waves keep coming after each cleared wave. Items spawn around the house: grenades,
teddy bears, a first aid kit, sodas in the fridge, a kitchen knife, a frying pan and a flashlight.
Outside you'll find a broom, rake, shovel, baseball bat and golf club.

### Time of day

Settings has a Time of day option: midnight (moonlight and stars), sunset, or day. In multiplayer
the host's choice is used for everyone.

### Multiplayer

- **Quick Join** puts you in a random public server, or creates one if none is open.
- **Create Server** with your own code, or leave it blank for a random one. Codes are unique: you
  can't create a server with a code that's already in use. Untick "Public" to keep it out of
  Quick Join.
- **Join by Code** joins a friend's server. Up to 6 players.

One player's game acts as the host and simulates the intruders. If the host leaves, another
player takes over automatically.

### Customize

Body type, skin tone, eyes, eye color, eyebrows, mouth, facial hair, hair style and color, top,
bottoms, shoes and an accessory (cap, beanie, glasses, shades, headphones, earrings). Other players
see your look and name.

## Code layout

```
server.js            static file server + WebSocket room/relay server
public/index.html    screens + HUD markup
public/style.css     UI styles (compact, landscape, safe-area aware)
public/js/main.js    boot, menus, customization, settings, render loop
public/js/game.js    player, host simulation, replication, items, grenades, waves
public/js/ai.js      intruder behaviors
public/js/world.js   neighborhood, house, furniture, doors, lights, collision
public/js/character.js  humanoids built from shapes + procedural animation
public/js/items.js   item definitions, models, icons
public/js/nav.js     A* pathfinding grid
public/js/ui.js      touch controls, hotbar, inventory, prompts, labels
public/js/net.js     WebSocket client
```
