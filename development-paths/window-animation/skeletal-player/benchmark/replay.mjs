// The input dispatcher is the same one the user drives from the stage handlers.
// A 30 Hz display still consumes every event in the fixed 60 Hz pointer stream.
export async function createReplay(base='') {
  const {CharacterTouchModel}=await import(base+'/skeletal-player/gesture.mjs');
  const character=await(await fetch(base+'/examples/apricot/character.json')).json();
  const controls=new CharacterTouchModel(character.touchZones,{touchReturnMs:character.interruptRules.touchReturnMs});
  const rect={left:0,top:0,width:240,height:200};
  return {controls,rect,dispatch(event,time) {
    const {type,id,x,y}=event;
    if (type==='down') controls.down(id,x,y,rect,time);
    if (type==='move') controls.move(id,x,y,time);
    if (type==='up') { controls.move(id,x,y,time); controls.up(id,time); }
    if (type==='cancel') controls.up(id,time);
  }};
}
