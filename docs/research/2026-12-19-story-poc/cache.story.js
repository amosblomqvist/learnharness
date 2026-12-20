// The narration. {name} marks the next word, so a picture can move when that word is spoken.
export const title = "Why caches go stale";
export const about = "A 92 second narrated animated story that explains what a cache is, why its data goes stale and what TTL means, using a milk stall and a warehouse on a hill. Press play, jump between eight parts, change speed, then answer one question. Looks like a vertical short video with word-by-word captions.";
export const voice = "michael";
export const spoken = { TTL: "T T L" };
export const scenes = [
	{
		say: "This is {mia}Mia. She runs a tiny milk stall. But the milk {nothere}isn't here. It's all {up}up there, in the warehouse on the hill.",
	},
	{
		say: "A {c1}customer asks for {ask1}milk. So Mia {go1}walks up to the warehouse, picks up one carton, and {down1}walks all the way back down. It {works}works. It's just {slow}slow.",
	},
	{
		say: "Then {more}more people show up, and they all want the {same}same thing. {w2}One customer, one walk. {w3}Another customer, another walk. And the {queue}queue only gets longer.",
		hold: 0.5,
	},
	{
		say: "So Mia {change}changes one thing. On her next {go4}trip, she brings back a whole {crate}crate, and leaves it on the {counter}counter. Now someone {ask4}asks for milk, and it's already {there}there. No walk. {n1}Next. {n2}Next. {n3}Next.",
		hold: 0.7,
	},
	{
		say: "{that}That is a cache. The {wh}warehouse is your {db}database. It has everything, but it's far away. The {ct}counter is the {cache}cache. Small, close, and full of whatever people keep asking for.",
	},
	{
		say: "But there's a {catch}catch. One day, the price of milk goes {rise}up. The warehouse {knows}knows. The counter {doesnt}doesn't. So Mia keeps {sell}selling at the old price. Engineers call that {stale}stale data.",
		hold: 0.4,
	},
	{
		say: "So she puts a {timer}timer on the crate. When the time {out}runs out, she {bin}throws away what's on the counter, and {go7}walks up once more for the {fresh}fresh version. That timer has a name. Time to {live}live, or {ttl}TTL.",
		hold: 0.4,
	},
	{
		say: "And now you can see the {trade}trade. A {short}short timer means fresh answers, but more {walks}walks. A {long}long timer means fast answers, but sometimes {old}old ones. So the real question about any cache is, how old is {end}too old?",
		hold: 1.2,
	},
];
