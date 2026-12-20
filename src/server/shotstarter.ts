/**
 * The kinds of shot a ruleset library begins with (rulesets.ts gives them once, as tags with a
 * ruleset each, to a library that was never given them). They are what the director's rules had on
 * where a video's picture lies and what its camera does before there were kinds of shot (2026-12-12),
 * filled into the blank card. From the moment they are in the library they are the lab's, like a tag
 * and a ruleset it wrote itself: it rewrites them, removes them and adds to them, and nothing here is
 * read again.
 */
import type { ShotCard } from '../shared/shots'

export type StarterShot = Omit<ShotCard, 'changedAt' | 'changedBy'>
type Starter = StarterShot

export const STARTER_SHOTS: Starter[] = [
  {
    id: 'spot',
    name: 'On the spot',
    about: 'What happens plays out where everyone already is.',
    when: 'the moment plays out where the people are: talk, a reaction, a look, something done with the hands or the body on the spot, a step closer or away inside the frame. The shot of most turns, and the one in doubt.',
    picture:
      "The instant is BEFORE the first movement of the reply's main action, never partway through it: a glove that comes off is still fully on, and the hand that will pull it is at most reaching for it. A half-done action makes a muddled picture and leaves the video nothing to show. When the reply does several things one after the other, the instant is before the FIRST of them, even when a later one is the more striking: a reply that fights its way to a door and then breaks the door down opens on the fight, with the door still ahead. A picture set at a later action leaves the video no way to show what came before it.",
    camera: 'still',
    offered: 'always',
    pass: 'The place behind the people holds still; the picture is the instant before the action, and the video is the action.'
  },
  {
    id: 'arrival',
    name: 'Arrival',
    about: 'Someone comes up to the camera from a distance.',
    when: 'someone comes up to where the camera is from a distance: walking up, crossing the room or the lot, approaching to greet.',
    picture:
      'AN ARRIVAL IS WALKED OUT: the instant is them still at that distance, in a shot wide enough to show them whole and the ground they will cover. Someone who is already near in the picture cannot be shown arriving.',
    account: '{account} walks them up and has them stop close, and what they do or say on arriving follows.',
    camera: 'still',
    offered: 'always',
    pass: 'The place holds still; they start far off and seen whole, cover the ground and stop close.'
  },
  {
    id: 'travel',
    name: 'Travel',
    about: 'People are on the way somewhere, and the camera goes with them.',
    when: "the moment travels on through the place further than the frame holds, so that a camera that stays put could not show it: {user} has set off in their message (walking away, leading the way), the reply has people walk or run somewhere together, a chase, a ride; or the one whose eyes the camera is ({user}, in a picture seen through {user}'s eyes) is on the move: walking, climbing, turning to something, being led or carried.",
    picture:
      "The picture is THE TRAVEL ALREADY UNDER WAY: whoever goes with the camera is walking, in mid-stride, seen whole or from the knees up with the way they came behind them (image.figures and image.prompt say so). The video is the travel and nothing else: whatever the reply has them do on the spot before they set off (returning a handshake, picking up a bag, a first word said standing) is over at the picture's instant and is in neither the picture nor the account; a hand {user} shook has been let go, and they are walking. Someone who follows {user} is seen from the front, walking toward a camera that backs away ahead of them.",
    account:
      '{account} says of whoever travels with the camera WHICH WAY THEY GO IN THE FRAME, for as long as they go: they walk TOWARD the camera as it backs away, AWAY from it as it follows, or ALONGSIDE it. "Walks forward", "sets off", "hurries after him" or "turns to follow" do not say which of these it is. Someone who faces the camera in the picture and follows it keeps facing it the whole way: they do not turn, and the account does not have them turn. Wrong: "She turns and follows him down the hall." Right: "She walks toward the camera, which backs away down the hall ahead of her, her boots clicking on the floor." THE TRAVEL FILLS THE VIDEO: they are still going in the last frame, at one even pace. What they say and do happens AS they go and is told that way ("as she walks toward the camera she hugs her bag closer and catches her toe without stopping"), never as a stage before the walk or after it: not "she answers, then sets off", not "she rights herself and stands there". They stop only where the reply has them arrive or stop.',
    camera: 'moves',
    cameraHow:
      'it is one short plain sentence for its one move: which way the camera goes, how fast, and what stays as it is in the frame: "moves backward down the hall at her walking pace, keeping her at the same size in the frame as she follows", "walks forward beside her along the path", "turns to the left with him as he crosses to the door".',
    move: 'moves with them at their pace, keeping them at the same size in the frame',
    offered: 'always',
    pass: 'The place passes by; whoever travels is under way from the first frame to the last at one pace and keeps their size in the frame; what is said is said while going.'
  },
  {
    id: 'directed',
    name: 'As you directed',
    about: 'A shot the player described themselves.',
    when: 'the person who plays {user} has said, out of character, HOW THIS VIDEO IS TO BE FILMED: what the camera does (a push-in, a turn around someone, a camera that rises), the framing or the angle, or a shot that is none of the others. They say so under DIRECTION FROM THE PLAYER or in their direction for this chat. This comes before the other shots, and only when they said it: a direction that says what happens, and nothing of how it is filmed, is filmed as one of the other shots.',
    picture:
      'The picture is framed as they asked and is the first frame of the shot they asked for. What they did not say goes by the shot the moment is nearest to: the instant before the first movement of the main action when it plays out where the people are, someone still at a distance when they come up, the travel already under way when it travels.',
    account: '{account} tells what happens as the camera they asked for sees it, from the first frame to the last.',
    camera: 'asked',
    cameraHow: 'it is what the player asked of the camera, in one short plain sentence, or "still" when they asked for a camera that stays put.',
    offered: 'directed',
    pass: 'The video is filmed as the player asked: their camera, their framing.'
  }
]
