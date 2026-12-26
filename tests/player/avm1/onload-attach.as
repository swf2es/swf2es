// The second frame's script of onload.as, over the clips its timeline places.
delete MovieClip.prototype.onLoad;
plain.onLoad = late;
acting.onLoad = late;

trace("attach, no class");
attachMovie("bare", "bare1", 1);
bare1.onLoad = late;
attachMovie("bare", "bare2", 2, { given: 2, onLoad: late });
attachMovie("own", "own1", 3);
createEmptyMovieClip("empty", 4);
empty.onLoad = late;

trace("attach, a class");
attachMovie("kid", "kid1", 5, { given: 42 });
attachMovie("kid", "kid2", 6);
kid2.onLoad = late;
attachMovie("kid", "kid3", 7);
kid3.onLoad = null;
var Mute = classed("Mute", false);
Object.registerClass("kid", Mute);
attachMovie("kid", "mute1", 8);
mute1.onLoad = late;
mute1.inner.onLoad = late;
attachMovie("kid", "mute2", 9, { onLoad: late });
Mute.prototype.onLoad = late;
attachMovie("kid", "mute3", 10);

trace("duplicate");
acting.duplicateMovieClip("acting1", 11);
acting1.onLoad = late;
plain.duplicateMovieClip("plain1", 12);
plain1.onLoad = late;
kid1.duplicateMovieClip("kid4", 13, { given: 13 });

MovieClip.prototype.onConstruct = function () { tell(this, "MovieClip's onConstruct"); };
attachMovie("bare", "bare3", 14, { given: 3 });
trace("frame 2 ends");
