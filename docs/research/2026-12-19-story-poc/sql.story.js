// The narration. {name} marks the next word, so a picture can move when that word is spoken.
export const title = "SQL and NoSQL, and when to use each";
export const about = "A narrated animated explainer for engineers on SQL and NoSQL databases. It follows one online order through tables, joins, transactions, documents and partitions, shows which databases belong to each family and what they are for, then asks one question. Vertical short video with word-by-word captions, part jumps and speed control.";
export const voice = "michael";
export const spoken = { SQL: "sequel", NoSQL: "no sequel", MySQL: "my sequel", SQLite: "sequel light", MongoDB: "Mongo D B", Redis: "Reddis", Neo4j: "Neo four J" };
export const scenes = [
	{
		say: "One online {order}order. A {who}customer, {prod}two products, and a {tot}total. Your backend has to {store}store it. {sql}SQL and {nosql}NoSQL databases give that order a different {shape}shape. And the shape decides what is easy later.",
	},
	{
		say: "A SQL database, like {pg}Postgres, {my}MySQL or {lite}SQLite, splits it into {tables}tables. One for {cust}customers, one for {orders}orders, and one for the {items}items in each order. Each fact is stored {once}once, and rows point to each other with {keys}keys.",
		hold: 0.5,
	},
	{
		say: "The database {checks}checks those keys for you. Insert an order for customer {bad}ninety-nine, who doesn't exist, and the write is {reject}rejected. And a {join}join combines tables when you ask. So you can ask {new}new questions later, like, how much did each customer {spend}spend?",
		hold: 0.8,
	},
	{
		say: "You also get {tx}transactions. {t1}Reduce the stock, {t2}create the order, {t3}record the payment. If one step {fail}fails, the database {undo}undoes all of them. That's why {uses}payments, bookings and inventory usually live in SQL.",
		hold: 0.4,
	},
	{
		say: "A {doc}document database, like {mongo}MongoDB, keeps the order {together}together, the way your code uses it. So you get everything with a {read}single read. And the next document can have {extra}different fields. The cost is {copies}copies. If Ada's email is inside every order, and she {change}changes it, you have to update {every}every copy.",
		hold: 0.5,
	},
	{
		say: "But documents are only {family}one kind of NoSQL. {kv}Key-value stores, like {redis}Redis, return one value for one key. They're great for {sess}sessions and caches. {wide}Wide-column stores, like {cass}Cassandra, take {writes}heavy writes across many machines. Think messages, or sensor data. And {graph}graph databases, like {neo}Neo4j, follow {rels}relationships, for recommendations or fraud.",
		hold: 0.4,
	},
	{
		say: "Why would you give up {joins}joins? Often, for {scale}scale. Many NoSQL databases {split}split the data across machines, using a {key}key. Ask with that key, and {one}one machine answers. Ask {other}without it, and {all}every machine may have to search. You can {sqltoo}split SQL too, but joins and transactions between machines get {slower}slower.",
		hold: 0.4,
	},
	{
		say: "So {start}start from your questions, not from the database. Is your data {conn}connected? Do you need {rules}strict rules, or questions you can't {predict}predict yet? Choose SQL. {def}Postgres is a good default. Do you have {known}one known way to read the data, and a size or shape that tables handle {badly}badly? Choose the NoSQL database {built}built for that. And many real systems use {both}both.",
		hold: 1.6,
	},
];
