# The Neighbor

A 3D mobile game (landscape, touch controls). You come home to your house in a quiet suburban
neighborhood and find that intruders have moved in. Kill them or get them out, room by room,
alone or with friends on a shared server.

## Run it

```bash
npm install
npm start          # http://localhost:3000
```

Open the address on your phone (same Wi-Fi: `http://<your-computer-ip>:3000`) and turn the phone
sideways. It listens on `PORT` (default 3000).

Multiplayer works without any server of your own too: the GitHub Pages version
(https://loppemgottem2.github.io/New-7/) relays multiplayer through free public MQTT brokers
(HiveMQ, EMQX or shiftr.io, whichever answers first). When the page is served by `server.js`,
it uses that server's WebSocket relay instead.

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
| Doors | Tap anywhere on a door to open or close it. Tap the thumb-turn above a door's knob to lock or unlock it |
| Pop-up prompts | Tap "Pick up", "Open", "Turn On"... on the prompt floating over the object |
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
The Neighbor spawns once per house, in a random room, with a random difficulty (usually average or
worse, sometimes tough). Take him down and you move to a new house. Get knocked out with other players
still alive and you spectate with a flying camera until the next house. If you're the only player
left, it's game over and you restart. Every player sends a heartbeat, and the player list in the top
right shows who is alive, spectating, down, or has lost connection. Doors, kitchen cabinets, the bathroom vanity and the fridge all open
and close. Every room has a light switch. With the lights off the house is dark, apart from the
evening sun coming through the windows.

### The Neighbor (100 health)

Every house has one intruder: **the Neighbor**, an old to middle-aged man in a brown sweater and jeans. It's his house.

- **His flashlight**: he's paranoid. He always fetches his flashlight from the tool room workbench and keeps it on,
  stopping in rooms to sweep them with it. He drops it when he goes for a weapon.
- **At home** he walks from room to room, opens and closes doors, flips light switches, keeps the front and back doors
  locked, picks up items and uses them (flashlight in the dark, sodas, first aid kits). If a window is broken and he
  has the hammer from the tool room, he nails boards over it.
- **Vision**: he only sees what's in front of him (about 115 degrees), never through walls (but through window glass,
  unless it's boarded up), and not far in the dark
  unless you have a flashlight on.
- **Spotted on his property** (the house or the yard): "I FOUND YOU!" He goes for the strongest weapon he can get (he'll
  run back to the tool room for it rather than settle for something weak, and never takes the broom unless it's all
  that's left), and grabs a good weapon lying right by him, like one he just threw at you. His chainsaw runs while
  he's after you: he pull-starts it (2 or 3 tugs on the cord) once he's after you, doesn't swing it but pushes the bar into you and it
  cuts on contact, and switches it off when he gives up. He grabs a better weapon if he runs past one mid-chase. Getting a weapon always comes
  first (he never fights with his fists unless there's no weapon anywhere). Then he chases you at your running speed,
  unlocks doors and follows you out of the house. With a grenade he backs off if you're too close, pulls the pin and
  throws it, then goes for another weapon. Lose him and he runs to the last place he saw you, then on in the direction
  you were heading, and looks around.
- **Windows**: if a window is a much quicker way to you, he climbs through a broken one, or smashes his way through
  with any tool that breaks windows (boards need the hammer, axe, chainsaw or machete).
- **Aim**: his swings aim up or down at you, the same way yours follow where you look.
- **Throws his weapon** at you when you're nearly dead, or when there's another weapon close by he can grab right after.
- **Stairs**: he runs up and down the mansion's spiral staircase to get to you, even if you're partway up it.
- **Gives up** only once the chase is really on (he has his weapon and has seen you since): when you're far enough off
  his property, or when he's checked where he last saw you and where you were heading and searched without finding you: "GOOD JOB!" or
  "NEXT TIME!", then goes home and back to normal. Knock you out and it's "BYE BYE NOW!".
- **Blocks**: hit him from the front and he often throws his forearm up level across his body as a guard and takes
  only half the damage.

### Roofs

Every roof (yours, the porch roof and the neighbors') is solid: you can stand and walk on it if you get up there.

### Furniture physics

Chairs, stools, boxes, lamps and the other movable pieces are real physics objects: push them and tall, light ones tip
over on their edges; throw or blast them and they tumble, bounce off walls and land however they fall. Fixed
furniture collides with each of its actual parts (a bed's mattress and headboard separately), never with an
invisible box bigger than the object.

### Damage

Everyone has 100 health. Damage per hit (head hits do 1.6x, arms and legs less):

| Weapon | Damage | | Weapon | Damage |
| --- | --- | --- | --- | --- |
| Chainsaw | 95 | | Golf Club | 50 |
| Axe | 85 | | Hammer | 50 |
| Machete | 70 | | Frying Pan | 45 |
| Shovel | 60 | | Rake | 30 |
| Baseball Bat | 55 | | Broom | 12 |
| Kitchen Knife | 55 | | Fists | 10 |

A grenade does up to 140 to you (175 to the Neighbor) up close, flying furniture up to 80. The Neighbor hits nearly as
hard as you do with the same weapon.

### The tool room

Every house has a Tool Room with a workbench against a steel pegboard wall: the **rake**, **axe**, **machete**,
**hammer** and **shovel** hang on the pegboard; the **chainsaw**, a **grenade** and the Neighbor's **flashlight** lie on
the bench. (The rake and shovel only rarely get left out in the yard.)

### The chainsaw

You hold it out in front with both hands, pointing at the center of where you look. Press the action (sword) button
once to pull-start it: 2 or 3 pulls and it catches. While it runs the action button is hidden (there's no switching it
off), you hear the engine, the chain spins round the bar, and it cuts whatever the bar touches on its own: the
Neighbor (he can't block it), window glass, posts and boards. Put it away or throw it and it keeps running (thrown, it
hits hard and runs on where it lands); it only stops once you take it back in hand, and then the button comes back so
you can start it again.

### Breaking in through a window

Every window has four glass panes and four frame posts. Swing a hard tool at them (metal or hard wood:
bat, shovel, golf club, rake, frying pan, kitchen knife; not your fists or the broom). One swing smashes
a pane or chops off a post. Each piece breaks into a few big chunks that fall and land on
the floor. Once there's a gap big enough to fit through (at least about 0.55 m wide and 0.75 m tall, from
the sill up, for example two panes on one side plus the post between them), walk up to it, face it and
press Jump to climb through. Higher windows work too if the sill is within jumping reach, like an upstairs
window you can reach from a porch or stairs: hold Jump while you jump up to it.

A thrown grenade, metal or hard tool, first aid kit or flashlight, or a flying piece of furniture, breaks the glass or
post it hits and flies on through the hole.

Boards the Neighbor nails over a window block it completely. Only the hammer, axe, chainsaw or machete knock them off
(three hits each); other tools just thud off them.

### Locked doors

Every door has a metal thumb-turn lock on the door itself, just above the knob, on one side only: the inside
of the front and back doors, and the room side of inside doors. Tap it to lock (it twists a quarter turn)
or unlock (it twists back). The front and back doors start locked. Tap a locked door and it only budges
in its frame: "It's locked." The Neighbor unlocks doors on his way through when he's on the lock's side.

Items spawn around the house: grenades, a first aid kit, sodas in the fridge, a kitchen knife, a frying pan and a flashlight.
Outside you'll find a broom, rake, shovel, baseball bat and golf club.

### Footsteps

Footsteps match what you walk on: grass, the asphalt street, concrete sidewalks, paths, porches, driveways and
patios, and each floor inside (wood, tile, carpet, marble, concrete).

### Lights and shadows

The sun and every flashlight beam (yours, the Neighbor's, one left lying on the floor) cast shadows: a flashlight's
light stops at walls and doors instead of shining through them. Room lamps don't cast shadows (it's too slow on
phones). The Low quality setting turns flashlight shadows off too.

### Time of day

Every game starts in daylight. Each new house after that gets a random time of day: day, sunset or midnight
(moonlight and stars). The host can still change the current house's time in Settings.

### Performance

Room lamps share a small pool of lights (4 on Medium, 2 on Low, 6 on High) that follow the lit rooms nearest your
camera; collision checks only look at nearby objects (a 2 m grid); furniture physics sleeps when nothing moves; and
each player's own game hides rooms its camera can't see, from inside or outside (through windows and open doors).

### Multiplayer

- **Quick Join** puts you in a random public server, or creates one if none is open.
- **Create Server** with your own code, or leave it blank for a random one. Codes are unique: you
  can't create a server with a code that's already in use. Untick "Public" to keep it out of
  Quick Join.
- **Join by Code** joins a friend's server. Up to 6 players.

One player's game acts as the host and simulates the Neighbor. If the host leaves, another
player takes over automatically. Works on the GitHub Pages link: no setup needed.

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
public/js/ai.js      the Neighbor's behavior
public/js/world.js   neighborhood, house, furniture, doors, lights, collision
public/js/windows.js breakable windows, falling chunks, climbing through
public/js/furnphys.js rigid-body physics for movable furniture (cannon-es, vendored in public/vendor)
public/js/character.js  humanoids built from shapes + procedural animation
public/js/items.js   item definitions, models, icons
public/js/nav.js     A* pathfinding grid
public/js/ui.js      touch controls, hotbar, inventory, prompts, labels
public/js/net.js     multiplayer: WebSocket relay (server.js) or public MQTT broker (static hosting)
```
