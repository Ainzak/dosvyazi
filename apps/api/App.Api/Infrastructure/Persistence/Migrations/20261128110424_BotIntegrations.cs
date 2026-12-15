using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Api.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class BotIntegrations : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AlterColumn<Guid>(
                name: "AuthorId",
                table: "Messages",
                type: "uuid",
                nullable: true,
                oldClrType: typeof(Guid),
                oldType: "uuid");

            migrationBuilder.AddColumn<string>(
                name: "BotAuthorName",
                table: "Messages",
                type: "character varying(40)",
                maxLength: 40,
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "BotInstallationId",
                table: "Messages",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "BotInstallations",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    CommunityId = table.Column<Guid>(type: "uuid", nullable: false),
                    RequestId = table.Column<Guid>(type: "uuid", nullable: false),
                    RoleId = table.Column<Guid>(type: "uuid", nullable: false),
                    Name = table.Column<string>(type: "character varying(40)", maxLength: 40, nullable: false),
                    ChannelIds = table.Column<Guid[]>(type: "uuid[]", nullable: false),
                    ReadStructure = table.Column<bool>(type: "boolean", nullable: false),
                    SendMessages = table.Column<bool>(type: "boolean", nullable: false),
                    TokenHash = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    TokenVersion = table.Column<int>(type: "integer", nullable: false),
                    ExpiresAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    LastUsedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    DisabledAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_BotInstallations", x => x.Id);
                    table.ForeignKey(
                        name: "FK_BotInstallations_Communities_CommunityId",
                        column: x => x.CommunityId,
                        principalTable: "Communities",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_Messages_BotInstallationId_ChannelId_ClientMessageId",
                table: "Messages",
                columns: new[] { "BotInstallationId", "ChannelId", "ClientMessageId" },
                unique: true);

            migrationBuilder.AddCheckConstraint(
                name: "CK_Messages_OneAuthor",
                table: "Messages",
                sql: "(\"AuthorId\" IS NOT NULL AND \"BotInstallationId\" IS NULL AND \"BotAuthorName\" IS NULL) OR (\"AuthorId\" IS NULL AND \"BotInstallationId\" IS NOT NULL AND \"BotAuthorName\" IS NOT NULL)");

            migrationBuilder.CreateIndex(
                name: "IX_BotInstallations_CommunityId_RequestId",
                table: "BotInstallations",
                columns: new[] { "CommunityId", "RequestId" },
                unique: true);

            migrationBuilder.AddForeignKey(
                name: "FK_Messages_BotInstallations_BotInstallationId",
                table: "Messages",
                column: "BotInstallationId",
                principalTable: "BotInstallations",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_Messages_BotInstallations_BotInstallationId",
                table: "Messages");

            migrationBuilder.DropTable(
                name: "BotInstallations");

            migrationBuilder.DropIndex(
                name: "IX_Messages_BotInstallationId_ChannelId_ClientMessageId",
                table: "Messages");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Messages_OneAuthor",
                table: "Messages");

            migrationBuilder.DropColumn(
                name: "BotAuthorName",
                table: "Messages");

            migrationBuilder.DropColumn(
                name: "BotInstallationId",
                table: "Messages");

            migrationBuilder.AlterColumn<Guid>(
                name: "AuthorId",
                table: "Messages",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"),
                oldClrType: typeof(Guid),
                oldType: "uuid",
                oldNullable: true);
        }
    }
}
