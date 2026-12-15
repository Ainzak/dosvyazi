using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;

#nullable disable

namespace App.Api.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class BotCommands : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "CommandsEnabled",
                table: "BotInstallations",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.CreateTable(
                name: "BotCommands",
                columns: table => new
                {
                    BotId = table.Column<Guid>(type: "uuid", nullable: false),
                    Name = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                    Definition = table.Column<string>(type: "jsonb", nullable: false),
                    RoleIds = table.Column<Guid[]>(type: "uuid[]", nullable: false),
                    ChannelIds = table.Column<Guid[]>(type: "uuid[]", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_BotCommands", x => new { x.BotId, x.Name });
                    table.ForeignKey(
                        name: "FK_BotCommands_BotInstallations_BotId",
                        column: x => x.BotId,
                        principalTable: "BotInstallations",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "BotInteractions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    BotId = table.Column<Guid>(type: "uuid", nullable: false),
                    ChannelId = table.Column<Guid>(type: "uuid", nullable: false),
                    CallerId = table.Column<Guid>(type: "uuid", nullable: false),
                    RequestId = table.Column<Guid>(type: "uuid", nullable: false),
                    Sequence = table.Column<long>(type: "bigint", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityAlwaysColumn),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    CommandName = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                    Arguments = table.Column<string>(type: "jsonb", nullable: false),
                    PublicResponse = table.Column<bool>(type: "boolean", nullable: false),
                    Response = table.Column<string>(type: "character varying(4000)", maxLength: 4000, nullable: true),
                    MessageId = table.Column<Guid>(type: "uuid", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_BotInteractions", x => x.Id);
                    table.ForeignKey(
                        name: "FK_BotInteractions_BotInstallations_BotId",
                        column: x => x.BotId,
                        principalTable: "BotInstallations",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_BotInteractions_BotId_CallerId_RequestId",
                table: "BotInteractions",
                columns: new[] { "BotId", "CallerId", "RequestId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_BotInteractions_BotId_Sequence",
                table: "BotInteractions",
                columns: new[] { "BotId", "Sequence" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_BotInteractions_CreatedAt",
                table: "BotInteractions",
                column: "CreatedAt");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "BotCommands");

            migrationBuilder.DropTable(
                name: "BotInteractions");

            migrationBuilder.DropColumn(
                name: "CommandsEnabled",
                table: "BotInstallations");
        }
    }
}
